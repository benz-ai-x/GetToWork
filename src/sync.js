import { allowedError, connect, readSource, services } from './connectors.js'
import { digest } from './records.js'
import { providers } from './platforms.js'
import { mask } from './read.js'
import { dayKey, zone } from './time.js'

export async function sync(state, runtime, signal) {
  const states = await runtime.snapshot(signal)
  const sessions = {}
  const sources = {}
  const now = runtime.now()
  const startLab = runtime.lab && !state.initialized
  await Promise.all(providers.map(async source => {
    const account = state.pins[source]
    const enabled = !!account || !!startLab
    const current = { phase: states[source], enabled, access: {}, write: {}, events: [], tasks: [], calendars: [] }
    sources[source] = current
    if (!enabled) return
    try {
      if (current.phase !== 'connected') throw new Error()
      const session = await connect(source, runtime.runner(source), account, signal)
      if (startLab) state.pins[source] = session.account
      current.identity = mask(session.who)
      const data = await readSource(session, now, state.calendars[session.account])
      Object.assign(current, data)
      sessions[source] = session
      const last = state.success[session.account] ??= {}
      for (const key of services) if (current.access[key] === 'ok') last[key] = Date.now()
      current.last = last
    } catch (error) {
      delete current.identity
      const reason = current.phase === 'connected' ? allowedError(error) : 'disconnected'
      current.access = { calendar: reason, tasks: reason }
      if (reason !== 'changed') current.last = state.success[account]
    }
  }))
  state.initialized = true
  const enabled = providers.filter(source => sources[source].enabled)
  const complete = kind => enabled.length > 0 && enabled.every(source => sources[source].access[kind] === 'ok')
  const events = enabled.flatMap(source => sources[source].events)
  const tasks = enabled.flatMap(source => sources[source].tasks)
    .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity))
  for (const source of providers) {
    delete sources[source].events
    delete sources[source].tasks
  }
  return {
    state, sessions, now, sources, enabled, events, tasks,
    calendarReady: complete('calendar'), tasksReady: complete('tasks'),
  }
}

function writeAccess(frame, source, kind) {
  const session = frame.sessions[source]
  if (!session || frame.sources[source].access[kind] !== 'ok') return 'unavailable'
  const grant = session.who.grants?.[kind]
  if (grant === false) return 'denied'
  const last = frame.state.permissions[session.account]?.[kind]
  return last || (grant ? 'granted' : 'unknown')
}

export function present(frame, lab) {
  const { state, sources, calendarReady, tasksReady, now } = frame
  const events = frame.events.map(({ marker, ...event }) => event)
  for (const source of frame.enabled) {
    for (const kind of services) sources[source].write[kind] = writeAccess(frame, source, kind)
  }
  // When only the task service is down, keep the account's occupied times
  // without revealing cached content or carrying data over to another user.
  for (const [key, plan] of Object.entries(state.plans)) {
    if (!plan.start || !plan.account || plan.account !== frame.sessions[plan.source]?.account) continue
    if (sources[plan.source].access.tasks === 'ok' || state.jobs['calendar:' + key]?.status === 'verified') continue
    events.push({ key, source: plan.source, local: true, title: '已保留的个人安排 · 待办待核实',
      start: plan.start, end: plan.end, locked: plan.locked, reserved: true })
  }
  const tasks = frame.tasks.map(task => {
    const { version, ...visible } = task
    const saved = state.plans[task.key]
    const plan = saved && { minutes: saved.minutes, priority: saved.priority, start: saved.start, end: saved.end, locked: saved.locked }
    const job = state.jobs['calendar:' + task.key]
    const linked = job?.status === 'verified'
    const event = linked && events.find(item => item.task === task.key)
    if (plan && linked && job.lastStart) Object.assign(plan, { start: job.lastStart, end: job.lastEnd })
    if (event) {
      event.late = !!task.due && event.end > task.due
    }
    if (plan?.start && !linked) {
      events.push({
        key: task.key, title: task.title, source: task.source, local: true, locked: plan.locked,
        start: plan.start, end: plan.end, late: !!task.due && plan.end > task.due,
      })
    }
    return { ...visible, plan, linked }
  })
  const jobs = Object.entries(state.jobs).filter(([, job]) => frame.sessions[job.source]?.account === job.account)
    .map(([key, job]) => ({
      key, kind: job.kind, source: job.source, target: job.target, status: job.status,
      error: job.error, moved: job.moved, missing: job.missing, eventId: job.eventId, task: job.task, start: job.start, end: job.end,
    }))
  const scope = providers.map(p => [
    sources[p].phase, sources[p].access, sources[p].write, sources[p].calendars, frame.sessions[p]?.who.grants,
  ])
  const revision = digest(zone(), dayKey(now), state.pins, state.hours, scope, tasks, frame.tasks.map(t => t.version), events, jobs)
  return {
    now, timezone: zone(), revision, hours: state.hours, calendarReady, tasksReady, sources, tasks, events, jobs,
    lab: !!lab, flags: lab?.flags,
  }
}
