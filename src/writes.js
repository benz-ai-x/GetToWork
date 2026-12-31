import { randomUUID } from 'node:crypto'
import { createEvent, finishTask, getEvent, getTask } from './connectors.js'
import { CheckError } from './read.js'
import { canWrite, pendingFor } from './policy.js'
import { requireTask } from './planning.js'
import { receipt } from './records.js'
import { collides, horizon, midnight } from './time.js'

const refused = new Set(['denied', 'restricted', 'expired', 'rejected', 'unsafe'])
const blocked = new Set(['denied', 'expired', 'restricted'])

export function review(frame, board, taskKey, kind) {
  if (!['tasks', 'calendar'].includes(kind)) throw new CheckError('invalid')
  const task = requireTask(board, taskKey)
  const { source, plan } = task
  const session = frame.sessions[source]
  const key = kind + ':' + task.key
  const previous = frame.state.jobs[key]
  if (pendingFor(board, task.key) || previous?.status === 'verified') throw new CheckError('pending')
  const permission = board.sources[source].write[kind]
  if (!canWrite(permission)) throw new CheckError(permission || 'unavailable')
  if (kind === 'tasks' && !task.writable) throw new CheckError('unsafe')
  if (kind === 'calendar') {
    if (!plan?.start || plan.start < board.now || board.sources[source].access.calendar !== 'ok') {
      throw new CheckError('range')
    }
    if (collides(board.events, plan, task.key)) {
      throw new CheckError('conflict')
    }
  }
  const calendar = board.sources[source].calendars.find(item => item.primary)
  if (source === 'feishu' && kind === 'calendar' && !calendar) throw new CheckError('scope')
  return {
    key, task: task.key, source, account: session.account, target: task.id, kind,
    calendarId: calendar?.id, start: plan?.start, end: plan?.end,
    marker: randomUUID(), revision: board.revision, expires: Date.now() + 120000,
  }
}

export function previewInfo(ticket, board) {
  const task = requireTask(board, ticket.task)
  const provider = board.sources[task.source]
  return {
    id: ticket.marker, kind: ticket.kind, source: ticket.source, task: task.key, target: task.id,
    identity: provider.identity, title: task.title, start: ticket.start, end: ticket.end,
    calendar: provider.calendars.find(item => item.primary)?.name || '个人日历',
    description: ticket.kind === 'calendar' ? receipt(ticket.marker) : null,
    permission: provider.write[ticket.kind], shared: task.shared, expires: ticket.expires,
  }
}

// Record the intent before invoking the CLI. An interrupted process will see an
// uncertain operation on restart, which permits reconciliation but never replay.
export async function submit(frame, board, ticket, runtime) {
  if (ticket.revision !== board.revision || ticket.expires <= Date.now()) throw new CheckError('changed')
  review(frame, board, ticket.task, ticket.kind)
  const session = frame.sessions[ticket.source]
  const expected = frame.tasks.find(task => task.key === ticket.task)
  const original = await getTask(session, ticket.target)
  if (ticket.account !== session.account || expected.version !== original.version ||
      !original.mine || original.done || original.mineDone || original.key !== ticket.task) throw new CheckError('changed')
  await session.verify()
  if (ticket.expires <= Date.now() || (ticket.kind === 'calendar' && ticket.start < runtime.now())) {
    throw new CheckError('changed')
  }
  const job = { ...ticket, status: 'uncertain' }
  frame.state.jobs[ticket.key] = job
  runtime.store.save(frame.state)
  try {
    if (ticket.kind === 'tasks') await finishTask(session, original, runtime.lifetime)
    else job.eventId = await createEvent(session, job, original, runtime.lifetime)
  } catch (error) {
    if (error instanceof CheckError && refused.has(error.message)) {
      job.status = 'failed'
      job.error = error.message
      if (blocked.has(job.error)) recordPermission(frame, job, job.error)
    }
  }
  runtime.store.save(frame.state)
}

function recordPermission(frame, job, value) {
  const permissions = frame.state.permissions[job.account] ??= {}
  permissions[job.kind] = value
}

// A missing record is local to a single operation. A changed identity, in
// contrast, invalidates everything read for that source in this refresh.
async function checkedRead(frame, session, read) {
  let value
  try { value = await read() } catch { /* keep the receipt pending */ }
  try {
    await session.verify()
    return value
  } catch {
    const source = session.source
    delete frame.sessions[source]
    frame.events = frame.events.filter(event => event.source !== source)
    frame.tasks = frame.tasks.filter(task => task.source !== source)
    frame.sources[source] = {
      phase: 'connected', enabled: true, access: { calendar: 'changed', tasks: 'changed' }, calendars: [], write: {},
    }
    frame.calendarReady = frame.tasksReady = false
  }
}

async function reconcileCalendar(frame, session, job) {
  const matches = frame.events.filter(event => event.source === job.source &&
    (!job.calendarId || event.calendarId === job.calendarId) &&
    (job.eventId ? job.eventId === event.id : event.marker === job.marker))
  if (matches.length > 1) return
  let event = matches[0]
  if (!event && job.eventId) {
    const past = (job.lastEnd ?? job.end) <= midnight(frame.now)
    if (job.status === 'verified' && past && !frame.tasks.some(task => task.key === job.task)) return
    event = await checkedRead(frame, session, () => getEvent(session, job.eventId, job.calendarId))
    if (event === null) {
      // Explicit cancellation is distinct from a missing or inaccessible ID.
      job.status = 'cancelled'
      job.missing = job.moved = false
      const plan = frame.state.plans[job.task]
      if (plan) frame.state.plans[job.task] = { minutes: plan.minutes, priority: plan.priority }
      return
    }
    if (event && event.end > midnight(frame.now) && event.start < horizon(frame.now)) frame.events.push(event)
  }
  if (!event) {
    if (job.status === 'verified') job.missing = true
    return
  }
  job.eventId = event.id
  job.lastStart = event.start
  job.lastEnd = event.end
  job.moved = event.start !== job.start || event.end !== job.end
  job.missing = false
  if (job.status === 'uncertain') recordPermission(frame, job, 'verified')
  job.status = 'verified'
  event.task = job.task
}

async function reconcileTask(frame, session, job) {
  const listed = frame.tasks.some(item => item.key === job.task)
  if (job.status === 'verified' && !listed) return
  const original = await checkedRead(frame, session, () => getTask(session, job.target))
  if (!original || original.key !== job.task || !original.mine) return
  if (!original.mineDone) {
    if (listed && !original.done && job.status === 'verified') job.status = 'reopened'
    return
  }
  if (job.status === 'uncertain') recordPermission(frame, job, 'verified')
  job.status = 'verified'
  frame.tasks = frame.tasks.filter(item => item.key !== job.task)
}

function reserveMissingEvent(frame, job) {
  const start = job.lastStart ?? job.start
  const end = job.lastEnd ?? job.end
  if (end <= midnight(frame.now) || start >= horizon(frame.now)) return
  if (frame.sessions[job.source]?.account !== job.account) return
  // A historical receipt cannot prove the current calendar is complete.
  // Never turn a missing detail into free time, even if tasks are down too.
  frame.calendarReady = false
  const access = frame.sources[job.source].access
  if (access.calendar === 'ok') access.calendar = 'incomplete'
  frame.events.push({
    key: job.key, source: job.source, task: job.task, start, end,
    title: '已保留的个人日程 · 原件待核实', local: true, reserved: true,
    locked: !!frame.state.plans[job.task]?.locked,
  })
}

export async function reconcile(frame) {
  for (const job of Object.values(frame.state.jobs)) {
    const session = frame.sessions[job.source]
    if (!session || session.account !== job.account || frame.sources[job.source].access[job.kind] !== 'ok') continue
    if (!['uncertain', 'verified'].includes(job.status)) continue
    if (job.kind === 'tasks') await reconcileTask(frame, session, job)
    else await reconcileCalendar(frame, session, job)
  }
  for (const job of Object.values(frame.state.jobs)) {
    if (job.kind !== 'calendar' || job.status !== 'verified') continue
    if (job.missing || frame.sources[job.source].access.calendar !== 'ok' &&
        !frame.events.some(event => event.task === job.task)) reserveMissingEvent(frame, job)
  }
  // Only a complete view of the same user's open items can release a slot.
  const open = new Set(frame.tasks.map(task => task.key))
  for (const [key, plan] of Object.entries(frame.state.plans)) {
    if (!plan.account || frame.sessions[plan.source]?.account !== plan.account ||
      frame.sources[plan.source].access.tasks !== 'ok' || open.has(key)) continue
    if (plan.start >= frame.now) delete frame.state.plans[key]
  }
}
