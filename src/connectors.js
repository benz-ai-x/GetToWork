import { CheckError, readIdentity } from './read.js'
import { accountKey, clean, eventRecord, identifier, link, receipt, taskRecord, uniqueTasks } from './records.js'
import { horizon, midnight, wall, zone } from './time.js'

export const services = ['calendar', 'tasks']
export const allowedError = error => error instanceof CheckError ? error.message : 'unavailable'

export async function connect(source, run, expected, signal) {
  const who = await readIdentity(source, run, signal)
  const account = accountKey(source, who)
  if (expected && account !== expected) throw new CheckError('changed')
  async function verify(checkSignal = signal) {
    const current = await readIdentity(source, run, checkSignal)
    if (accountKey(source, current) !== account ||
      JSON.stringify(current.grants) !== JSON.stringify(who.grants)) throw new CheckError('changed')
  }
  return { source, account, who, verify, adapter: adapters[source], invoke: (args, checkSignal = signal) => run(args, checkSignal) }
}

const lark = (...args) => [...args, '--as', 'user', '--json']

function rows(data, field) {
  const count = data?.[field + '_count']
  const values = data?.[field] ?? (count === 0 ? [] : null)
  if (!Array.isArray(values) || (count !== undefined && count !== values.length)) {
    throw new CheckError('incomplete')
  }
  return values
}

// Refuse a partial snapshot on a bad cursor, page limit, or mid-stream failure.
async function pages(session, request, field) {
  const all = []
  const seen = new Set()
  let cursor
  for (let i = 0; i < 100; i++) {
    const reply = await session.invoke(request(cursor))
    all.push(...rows(reply, field))
    if (!reply.has_more) return all
    cursor = identifier(reply.next_cursor ?? reply.page_token)
    if (seen.has(cursor)) throw new CheckError('incomplete')
    seen.add(cursor)
  }
  throw new CheckError('incomplete')
}

function eventCollector(session, start, until) {
  const unique = new Map()
  return {
    add(row, calendar) {
      const event = eventRecord(session, row, calendar)
      if (event && event.end > start && event.start < until && !unique.has(event.key)) unique.set(event.key, event)
    },
    values: () => [...unique.values()],
  }
}

async function calendars(session, selected) {
  const available = await pages(session, cursor =>
    lark('calendar', 'calendars', 'list', '--page-size', '100', ...(cursor ? ['--page-token', cursor] : [])), 'calendar_list')
  const result = available.filter(cal => !cal.is_deleted).map(cal => ({
    id: identifier(cal.calendar_id), name: clean(cal.summary_alias || cal.summary) || '飞书日历',
    primary: cal.type === 'primary' && cal.role === 'owner', role: cal.role,
  }))
  if (!result.some(cal => cal.primary)) throw new CheckError('incomplete')
  return result.map(cal => ({ ...cal, selected: cal.primary || selected.includes(cal.id) }))
}

const wecom = {
  taskPage: cursor => ['todo', 'list', '--status-filter', 'proceed', '--limit', '20',
    ...(cursor ? ['--cursor', cursor] : [])],
  async listEvents(session, start, until) {
    const all = eventCollector(session, start, until)
    const data = await session.invoke(['calendar', 'schedules', 'list', '--begin-time', wall(start),
      '--end-time', wall(until)])
    if (data.has_more) throw new CheckError('incomplete')
    for (const row of rows(data, 'schedule_list')) all.add(row)
    return { events: all.values(), calendars: [] }
  },
  async getTask(session, id) {
    const data = await session.invoke(['todo', 'get', '--items', JSON.stringify([{ todo_id: id }])])
    return rows(data, 'items').find(item => item.todo_id === id)
  },
  async getEvent(session, id) {
    const data = await session.invoke(['calendar', 'schedules', 'get', '--schedule-ids', id])
    const row = rows(data, 'schedule_list').find(item => item.schedule_id === id)
    return row ? eventRecord(session, row) : undefined
  },
  async finishTask(session, task, signal) {
    const data = await session.invoke(['todo', 'finish', '--items', JSON.stringify([
      { todo_id: task.id, finished_all: false },
    ])], signal)
    const item = data.items?.find(item => item.todo_id === task.id)
    if (item?.success === false) throw new CheckError('rejected')
  },
  async createEvent(session, job, task, signal) {
    const body = {
      subject: task.title, description: receipt(job.marker), begin_time: wall(job.start), end_time: wall(job.end),
      timezone: { timezone_id: zone() }, allow_self_join: false,
    }
    const data = await session.invoke(['calendar', 'schedules', 'create', '--json', JSON.stringify(body)], signal)
    return data.schedule_id
  },
}

const feishu = {
  taskPage: cursor => lark('task', 'tasks', 'list', '--type', 'my_tasks', '--completed=false', '--page-size', '100',
    ...(cursor ? ['--page-token', cursor] : [])),
  async listEvents(session, start, until, selected) {
    const all = eventCollector(session, start, until)
    const list = await calendars(session, selected)
    if (selected.some(id => !list.some(cal => cal.id === id))) {
      return { events: [], calendars: list, problem: 'scope' }
    }
    try {
      for (const cal of list.filter(cal => cal.selected)) {
        const data = await session.invoke(lark('calendar', 'events', 'instance_view', '--calendar-id', cal.id,
          '--start-time', String(start / 1000), '--end-time', String(until / 1000)))
        if (data.has_more) throw new CheckError('incomplete')
        for (const row of rows(data, 'items')) all.add(row, cal)
      }
    } catch (error) {
      return { events: [], calendars: list, problem: allowedError(error) }
    }
    return { events: all.values(), calendars: list }
  },
  async getTask(session, id) {
    const data = await session.invoke(lark('task', 'tasks', 'get', '--task-guid', id))
    return data.task?.guid === id ? data.task : undefined
  },
  async getEvent(session, id, calendarId) {
    const data = await session.invoke(lark('calendar', 'events', 'get', '--calendar-id', identifier(calendarId), '--event-id', id))
    if (data.event?.event_id !== id) return
    return eventRecord(session, data.event, { id: calendarId })
  },
  async finishTask(session, task, signal) {
    await session.invoke(lark('task', '+complete', '--task-id', task.id), signal)
  },
  async createEvent(session, job, task, signal) {
    const stamp = ms => ({ timestamp: String(ms / 1000), timezone: zone() })
    const body = {
      summary: task.title, description: receipt(job.marker), start_time: stamp(job.start), end_time: stamp(job.end),
      visibility: 'default', free_busy_status: 'busy', need_notification: false,
    }
    const data = await session.invoke(lark('calendar', 'events', 'create', '--calendar-id', identifier(job.calendarId),
      '--idempotency-key', job.marker, '--data', JSON.stringify(body)), signal)
    return data.event?.event_id
  },
}

const adapters = { feishu, wecom }

async function listTasks(session) {
  const data = await pages(session, session.adapter.taskPage, 'items')
  return uniqueTasks(data.map(row => taskRecord(session, row)))
}

export async function readSource(session, now, selected = []) {
  const result = { events: [], tasks: [], calendars: [], access: {} }
  for (const service of services) {
    try {
      if (service === 'calendar') Object.assign(result, await session.adapter.listEvents(session, midnight(now), horizon(now), selected))
      else result.tasks = await listTasks(session)
      result.access[service] = service === 'calendar' && result.problem ? result.problem : 'ok'
    } catch (error) {
      result.access[service] = allowedError(error)
    }
    await session.verify()
  }
  return result
}

export async function taskListLocation(session, id) {
  if (session.source !== 'feishu') throw new CheckError('invalid')
  const { tasklist } = await session.invoke(lark('task', 'tasklists', 'get', '--tasklist-guid', identifier(id)))
  await session.verify()
  if (tasklist?.guid !== id) throw new CheckError('changed')
  return { name: clean(tasklist.name), url: link(tasklist.url) }
}

export async function getTask(session, id) {
  const row = await session.adapter.getTask(session, identifier(id))
  return taskRecord(session, row)
}

export function getEvent(session, id, calendarId) {
  return session.adapter.getEvent(session, identifier(id), calendarId)
}

export function finishTask(session, task, signal) {
  if (!task.writable || task.mineDone || task.done || !task.mine) throw new CheckError('unsafe')
  return session.adapter.finishTask(session, task, signal)
}

export function createEvent(session, job, task, signal) {
  return session.adapter.createEvent(session, job, task, signal)
}
