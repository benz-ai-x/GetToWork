export const minute = 60000
export const boardDays = 8
export const horizon = now => midnight(now, boardDays)
// Leave time to read a live suggestion. The isolated scenario uses a fixed clock.
export const planningStart = board => board.lab ? board.now : board.now + 2 * minute

// The client adopts the time zone of its DSH host. Model, editor and CLI
// boundaries all carry actual instants, including across daylight saving.
let boardZone
export const zone = () => boardZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
export const setBoardZone = value => { boardZone = value }
const formats = new Map()

function civil(ms, timeZone = zone()) {
  if (!formats.has(timeZone)) {
    formats.set(timeZone, new Intl.DateTimeFormat('en-CA', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }))
  }
  const parts = Object.fromEntries(formats.get(timeZone).formatToParts(ms).map(p => [p.type, Number(p.value)]))
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
}

function instant(civilTime, timeZone, normalize = false) {
  if (!Number.isFinite(civilTime)) return NaN
  let guess = civilTime
  for (let i = 0; i < 3; i++) {
    const correction = civilTime - (civil(guess, timeZone) + guess % 1000)
    if (!correction) return guess
    guess += correction
  }
  // A skipped hour may normalize a work boundary, never an explicit choice.
  return normalize ? Math.max(guess, guess + civilTime - civil(guess, timeZone)) : NaN
}

export function dayKey(ms) {
  return new Date(civil(ms)).toISOString().slice(0, 10)
}

export function midnight(ms, offset = 0) {
  return at(ms, 24 * offset)
}

export function at(ms, hour, minutes = 0) {
  const date = new Date(civil(ms))
  return instant(date.setUTCHours(hour, minutes, 0, 0), zone(), true)
}

export function clock(ms) {
  if (!Number.isFinite(ms)) return '—'
  return new Date(civil(ms)).toISOString().slice(11, 16)
}

export function inputTime(date, time) {
  if (!date || !time) return NaN
  return instant(Date.parse(date + 'T' + time + 'Z'), zone())
}

export const wall = ms => dayKey(ms) + ' ' + clock(ms) + ':00'
export const timeRange = item => clock(item.start) + '–' + (item.end === midnight(item.start, 1) ? '24:00' : clock(item.end))
export const overlaps = (a, b) => a.start < b.end && b.start < a.end
export const byStart = (a, b) => a.start - b.start || a.end - b.end

// Date-only fields are civil dates in the board, never UTC instants.
export function parseTime(value, timezone) {
  if (value == null || value === '') return NaN
  if (/^\d{10,13}$/.test(String(value))) {
    return Number(value) * (String(value).length === 10 ? 1000 : 1)
  }
  if (typeof value !== 'string') return NaN
  if (/^\d{4}-\d\d-\d\d$/.test(value)) {
    const result = inputTime(value, '00:00')
    return Number.isFinite(result) && dayKey(result) === value ? result : NaN
  }
  const iso = value.replace(' ', 'T')
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(iso)) return Date.parse(iso)
  const local = Date.parse(iso + 'Z')
  if (!timezone?.timezone_id && timezone?.timezone_offset != null) {
    return local - Number(timezone.timezone_offset) * 1000
  }
  return instant(local, timezone?.timezone_id || zone())
}

export function collides(events, slot, excludeKey) {
  return events.some(event => event.key !== excludeKey && event.busy !== false && overlaps(event, slot))
}

export function dueGroup(due, now) {
  if (!due) return 'none'
  if (due < now) return 'overdue'
  return due < midnight(now, 1) ? 'today' : 'later'
}

// Half-open intervals. Only genuine overlap conflicts. The moving cursor unions
// nested busy periods without subtracting the same minute twice.
export function timeline(items, day, hours = [9, 18]) {
  const from = midnight(day)
  const to = midnight(day, 1)
  const events = items.filter(item => overlaps(item, { start: from, end: to })).map(item => ({
    ...item, start: Math.max(from, item.start), end: Math.min(to, item.end),
    before: item.start < from, after: item.end > to,
  })).sort(byStart)
  const conflicts = []
  const busy = events.filter(item => item.busy !== false)
  const gaps = []
  let cursor = at(day, hours[0])
  const close = at(day, hours[1])
  for (let i = 0; i < busy.length; i++) {
    const a = busy[i]
    for (let j = i + 1; j < busy.length && busy[j].start < a.end; j++) {
      const b = busy[j]
      conflicts.push({ a: a.key, b: b.key, start: b.start, end: Math.min(a.end, b.end) })
    }
    const end = Math.min(a.start, close)
    if (cursor < end) gaps.push({ start: cursor, end })
    cursor = Math.max(cursor, a.end)
  }
  if (cursor < close) gaps.push({ start: cursor, end: close })
  return { events, gaps, conflicts }
}

export function findSlot(items, now, minutes, due, hours) {
  const earliest = Math.ceil(now / minute) * minute
  for (const gap of timeline(items, now, hours).gaps) {
    const start = Math.ceil(Math.max(gap.start, earliest) / minute) * minute
    const end = start + minutes * minute
    if (end <= gap.end && (!due || end <= due)) return { start, end }
  }
  return null
}
