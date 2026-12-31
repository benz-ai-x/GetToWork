import { allowedError, connect, readSource, services } from './connectors.js'
import { digest } from './records.js'
import { providers } from './platforms.js'
import { dayKey } from './time.js'

export function mask(who) {
  return {
    name: who.name, person: '…' + who.person.slice(-4), authority: '…' + who.authority.slice(-4),
    org: who.org ? '…' + who.org.slice(-4) : null,
  }
}

export async function sync(state, runtime, signal) {
  const states = await runtime.snapshot(signal)
  const sessions = {}
  const sources = {}
  const now = runtime.now()
  const startLab = runtime.lab && !state.initialized
  await Promise.all(providers.map(async source => {
    const account = state.pins[source]
    const enabled = !!account || !!startLab
    const current = { phase: states[source], enabled, access: {}, events: [], tasks: [], calendars: [] }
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

export function present(frame, lab) {
  const { state, sources, calendarReady, tasksReady, now } = frame
  const events = frame.events.map(({ marker, ...event }) => event)
  const tasks = frame.tasks.map(task => {
    const { version, ...visible } = task
    const plan = state.plans[task.key]
    const job = state.jobs['calendar:' + task.key]
    const linked = job?.status === 'verified'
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
      error: job.error, eventId: job.eventId, task: job.task, start: job.start, end: job.end,
    }))
  const scope = providers.map(p => [sources[p].phase, sources[p].access, sources[p].calendars])
  const revision = digest(dayKey(now), state.pins, state.hours, scope, tasks, frame.tasks.map(t => t.version), events, jobs)
  return {
    now, revision, hours: state.hours, calendarReady, tasksReady, sources, tasks, events, jobs,
    lab: !!lab, flags: lab?.flags,
  }
}
