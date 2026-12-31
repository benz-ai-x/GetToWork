import { createHash } from 'node:crypto'
import { CheckError } from './read.js'
import { midnight, parseTime } from './time.js'

export const digest = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
export const accountKey = (source, who) => digest(source, who.authority, who.org, who.person)
export const recordKey = (account, kind, id) => digest(account, kind, id)
const markerPrefix = 'Get To Work · '
export const receipt = marker => markerPrefix + marker

function receiptId(description) {
  const text = typeof description === 'string' && description.trim()
  if (!text || !text.startsWith(markerPrefix)) return
  const marker = text.slice(markerPrefix.length).trim()
  if (/^[a-f0-9-]{36}$/.test(marker)) return marker
}

export const clean = (value, max = 240) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''

export function identifier(value) {
  if (typeof value !== 'string' || !value || value.length > 512 || /^[-@]|\s|\0/.test(value)) {
    throw new CheckError('incomplete')
  }
  return value
}

export function link(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password &&
        /(^|\.)(feishu\.cn|larksuite\.com|weixin\.qq\.com|wecom\.work)$/.test(url.hostname)) return url.href
  } catch {}
  return null
}

function deadline(value, allDay) {
  if (value == null || value === '0' || value === '') return null
  const ms = parseTime(value)
  if (!Number.isFinite(ms)) throw new CheckError('incomplete')
  return allDay ? midnight(ms, 1) - 1 : ms
}

function feishuTask(row, person) {
  const assignees = row.members?.filter(m => m.role === 'assignee') ?? []
  const self = row.assignee_related?.find(m => m.id === person)
  const assigned = assignees.some(m => m.id === person)
  const done = Number(row.completed_at) > 0 || row.status === 'done'
  return {
    id: identifier(row.guid), title: clean(row.summary), url: link(row.url),
    due: deadline(row.due?.timestamp, row.due?.is_all_day), dateOnly: !!row.due?.is_all_day,
    lists: (row.tasklists ?? []).map(list => clean(list.tasklist_guid)).filter(Boolean),
    locations: (row.tasklists ?? []).filter(list => list.tasklist_guid).map(list => ({
      id: clean(list.tasklist_guid), section: clean(list.section_guid), url: link(list.url),
    })),
    revision: row.updated_at, owners: assignees.map(member => member.id).sort(),
    // my_tasks is an assignment filter. Missing membership still precludes a write.
    mine: assigned || !assignees.length,
    done, mineDone: assigned && (self ? Number(self.completed_at) > 0 : assignees.length === 1 && done),
    writable: assigned && assignees.length === 1 && !row.custom_complete,
    shared: assignees.length > 1, mode: row.mode,
  }
}

function wecomTask(row, person) {
  const followers = row.followers ?? []
  const self = followers.find(follower => follower.userid === person)
  const status = followers.length && !self ? undefined : self?.user_status ?? row.user_status
  const done = row.status === 'finished'
  return {
    id: identifier(row.todo_id), title: clean(row.title), url: null,
    due: deadline(row.deadline?.value, row.deadline?.type === 'date'), dateOnly: row.deadline?.type === 'date',
    lists: [clean(row.source)].filter(Boolean), revision: row.update_time,
    owners: followers.map(member => member.userid).sort(),
    mine: row.status !== 'deleted' && ['accept', 'finished'].includes(status),
    done, mineDone: status === 'finished',
    writable: status === 'accept' && (!followers.length || !!self) && row.status === 'proceed',
    shared: followers.length > 1,
  }
}

export function taskRecord(session, row) {
  if (!row || row.success === false) throw new CheckError('incomplete')
  const { source, who, account } = session
  const task = (source === 'wecom' ? wecomTask : feishuTask)(row, who.person)
  const { owners, revision, mode, ...visible } = task
  return {
    ...visible, title: task.title || '未命名待办', source, key: recordKey(account, 'task', task.id),
    version: digest(revision, owners, mode, task.title, task.due, task.done, task.mine, task.mineDone, task.writable),
  }
}

export function uniqueTasks(rows) {
  const tasks = new Map()
  for (const row of rows) {
    const prior = tasks.get(row.key)
    if (prior && prior.version !== row.version) throw new CheckError('incomplete')
    if (!prior) tasks.set(row.key, row)
    else {
      prior.lists = [...new Set([...prior.lists, ...row.lists])]
      if (row.locations) {
        for (const location of row.locations) {
          if (!prior.locations.some(l => l.id === location.id && l.section === location.section)) prior.locations.push(location)
        }
      }
    }
  }
  return [...tasks.values()].filter(task => task.mine && !task.mineDone && !task.done)
    .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity) || a.key.localeCompare(b.key))
}

export function eventRecord(session, row, calendar) {
  if (['cancelled', 'canceled', 'deleted'].includes(row.status) ||
      ['decline', 'removed'].includes(row.self_rsvp_status)) return null
  const wc = session.source === 'wecom'
  const id = identifier(wc ? row.schedule_id : row.event_id)
  const allDay = wc ? !!row.is_all_day : !!row.start_time?.date
  const start = wc ? parseTime(row.begin_time, allDay ? null : row.timezone)
    : parseTime(row.start_time?.date || row.start_time?.timestamp)
  let end = wc ? parseTime(row.end_time, allDay ? null : row.timezone)
    : parseTime(row.end_time?.date || row.end_time?.timestamp)
  if (allDay && end === start) end = midnight(start, 1)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new CheckError('incomplete')
  const marker = receiptId(row.description)
  return {
    source: session.source, id, key: recordKey(session.account, 'calendar', [id, start]),
    title: clean(wc ? row.subject : row.summary) || '忙碌', allDay, start, end,
    busy: row.free_busy_status !== 'free', location: clean(wc ? row.location : row.location?.name),
    calendar: clean(row.calendar_name) || calendar?.name || '个人日历',
    calendarId: row.cal_id || calendar?.id, url: link(row.app_link), marker,
  }
}
