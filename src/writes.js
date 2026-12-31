import { randomUUID } from 'node:crypto'
import { createEvent, finishTask, getEvent, getTask } from './connectors.js'
import { CheckError } from './read.js'
import { requireTask } from './planning.js'
import { overlaps } from './time.js'

const refused = new Set(['denied', 'restricted', 'expired', 'rejected', 'unsafe'])
const misses = new Set(['failed', 'uncertain'])

export function review(frame, board, taskKey, kind) {
  if (!['tasks', 'calendar'].includes(kind)) throw new CheckError('invalid')
  const task = requireTask(board, taskKey)
  const { source, plan } = task
  const session = frame.sessions[source]
  const key = kind + ':' + task.key
  const previous = frame.state.jobs[key]
  if (previous && previous.status !== 'failed') throw new CheckError('pending')
  if (kind === 'tasks' && !task.writable) throw new CheckError('unsafe')
  if (kind === 'calendar') {
    if (!plan?.start || plan.start < board.now || board.sources[source].access.calendar !== 'ok') {
      throw new CheckError('range')
    }
    if (board.events.some(event => event.key !== task.key && event.busy !== false && overlaps(event, plan))) {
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
    description: ticket.kind === 'calendar' ? 'Get To Work · ' + ticket.marker : null,
    shared: task.shared, expires: ticket.expires,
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
      !original.mine || original.mineDone || original.key !== ticket.task) throw new CheckError('changed')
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
    }
  }
  runtime.store.save(frame.state)
}

async function verifyCalendar(frame, session, job) {
  const matches = frame.events.filter(event => event.source === job.source &&
    (!job.calendarId || event.calendarId === job.calendarId) &&
    (job.eventId ? job.eventId === event.id : event.marker === job.marker))
  if (matches.length > 1) return false
  let event = matches[0]
  if (!event && job.eventId) event = await getEvent(session, job.eventId, job.calendarId)
  if (!event || event.start !== job.start || event.end !== job.end) return false
  if (!job.eventId && event.marker !== job.marker) return false
  job.eventId = event.id
  if (!matches.length) frame.events.push(event)
  return true
}

export async function reconcile(frame) {
  for (const job of Object.values(frame.state.jobs)) {
    const session = frame.sessions[job.source]
    if (!session || session.account !== job.account || frame.sources[job.source].access[job.kind] !== 'ok') continue
    if (job.status === 'uncertain') {
      try {
        const confirmed = job.kind === 'tasks'
          ? (await getTask(session, job.target)).mineDone
          : await verifyCalendar(frame, session, job)
        await session.verify()
        if (confirmed) job.status = 'verified'
      } catch (error) {
        if (error instanceof CheckError && error.message === 'changed') throw error
      }
    }
    if (misses.has(job.status)) continue
    if (job.kind === 'tasks') {
      frame.tasks = frame.tasks.filter(item => item.key !== job.task)
      const plan = frame.state.plans[job.task]
      if (plan?.start >= frame.now) delete frame.state.plans[job.task]
    } else {
      const linked = frame.events.find(event => event.source === job.source && event.id === job.eventId)
      if (linked) linked.task = job.task
    }
  }
}
