export const minute = 60000
export const pad = n => String(n).padStart(2, '0')
export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export function dayKey(ms) {
  const d = new Date(ms)
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
}

export function midnight(ms, offset = 0) {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime()
}

export function at(ms, hour, minutes = 0) {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, minutes).getTime()
}

export function clock(ms) {
  const d = new Date(ms)
  return pad(d.getHours()) + ':' + pad(d.getMinutes())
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
    const result = Date.parse(value + 'T00:00:00')
    return dayKey(result) === value ? result : NaN
  }
  const iso = value.replace(' ', 'T')
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) || !timezone) return Date.parse(iso)
  const local = Date.parse(iso + 'Z')
  if (!Number.isFinite(local)) return NaN
  if (!timezone.timezone_id) return timezone.timezone_offset == null
    ? Date.parse(iso) : local - Number(timezone.timezone_offset) * 1000
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone.timezone_id, hourCycle: 'h23', dateStyle: 'short', timeStyle: 'medium',
  })
  let guess = local
  for (let i = 0; i < 3; i++) {
    const correction = local - Date.parse(format.format(guess).replace(' ', 'T') + 'Z')
    if (!correction) return guess
    guess += correction
  }
  return NaN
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
    const start = Math.max(gap.start, earliest)
    const end = start + minutes * minute
    if (end <= gap.end && (!due || end <= due)) return { start, end }
  }
  return null
}
