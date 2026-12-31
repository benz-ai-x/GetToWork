import { randomUUID } from 'node:crypto'
import { advise, modelRoute } from './advice.js'
import { taskListLocation } from './connectors.js'
import { providers } from './platforms.js'
import { accountKey } from './records.js'
import { CheckError } from './read.js'
import { planTask, requireTask } from './planning.js'
import { present, sync } from './sync.js'
import { previewInfo, reconcile, review, submit } from './writes.js'
import { seedDemoPlans } from './demo.js'

export function workspace(runtime) {
  let queue = Promise.resolve()
  const previews = new Map()
  const analyses = new Map()

  async function load(state, signal) {
    const first = runtime.lab && !state.initialized
    const frame = await sync(state, runtime, signal)
    if (first) seedDemoPlans(frame)
    await reconcile(frame)
    runtime.store.save(state)
    const board = present(frame, runtime.lab)
    for (const entries of [previews, analyses]) {
      for (const [id, item] of entries) {
        if (item.revision !== board.revision || item.expires <= Date.now()) entries.delete(id)
      }
    }
    return { frame, board }
  }

  async function dispatch(input, signal) {
    signal.throwIfAborted()
    const { op, source } = input
    const state = runtime.store.load()
    if (op === 'enable') {
      if (!providers.includes(source) || (await runtime.snapshot(signal))[source] !== 'connected') throw new CheckError('changed')
      const who = await runtime.checks.verify(source, input.token, runtime.runner(source), signal)
      if (!who.org && input.orgConfirmed !== true) throw new CheckError('organization')
      state.pins[source] = accountKey(source, who)
      delete state.permissions[state.pins[source]]
      runtime.checks.reset(source)
    }
    if (op === 'disable') {
      if (!providers.includes(source)) throw new CheckError('invalid')
      delete state.pins[source]
      runtime.checks.reset(source)
    }
    if (op === 'demo') {
      if (!runtime.lab) throw new CheckError('invalid')
      runtime.lab.change(input.name)
    }
    if (op === 'cancel') {
      previews.delete(input.id)
      return { cancelled: true }
    }
    const { frame, board } = await load(state, signal)
    if (['enable', 'disable', 'refresh', 'demo'].includes(op)) return { board }
    if (board.revision !== input.revision) return { board, error: 'changed' }
    switch (op) {
      case 'location': {
        const task = requireTask(board, input.task)
        if (!task.locations?.some(list => list.id === input.list)) throw new CheckError('invalid')
        return { location: await taskListLocation(frame.sessions[task.source], input.list) }
      }
      case 'calendars': {
        const list = board.sources.feishu.calendars
        if (!frame.sessions.feishu || !Array.isArray(input.ids) || !list.length ||
            input.ids.some(id => !list.some(cal => cal.id === id && !cal.primary))) throw new CheckError('invalid')
        state.calendars[frame.sessions.feishu.account] = [...new Set(input.ids)]
        break
      }
      case 'hours': {
        const { start, end } = input
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > 24 || start >= end) {
          throw new CheckError('range')
        }
        state.hours = [start, end]
        break
      }
      case 'plan':
        planTask(state, board, input)
        break
      case 'advice': {
        const route = modelRoute(runtime.ctx, runtime.lab && !runtime.useMock)
        const result = await advise(board, input.selection, { ...runtime, ask: (payload, abort) =>
          runtime.ask(route, payload, abort) }, signal)
        const id = randomUUID()
        const updated = await load(state, signal)
        if (updated.board.revision !== board.revision) return { board: updated.board, error: 'changed' }
        analyses.clear()
        const expires = Math.min(Date.now() + 300000,
          ...result.suggestions.map(item => Date.now() + item.start - updated.board.now + (runtime.lab ? 300000 : 0)))
        if (expires <= Date.now()) return { board: updated.board, error: 'changed' }
        analyses.set(id, { ...result, revision: board.revision, expires })
        return { board: updated.board, advice: { ...result, route, id, expires } }
      }
      case 'accept': {
        const analysis = analyses.get(input.id)
        const entry = analysis?.suggestions.find(item => item.task === input.task)
        if (!entry) throw new CheckError('changed')
        const task = requireTask(board, input.task)
        planTask(state, board, { mode: 'schedule', task: task.key, start: entry.start,
          minutes: task.plan.minutes, priority: task.plan.priority })
        const updated = present(frame, runtime.lab)
        analysis.suggestions = analysis.suggestions.filter(item => item !== entry)
        analysis.revision = updated.revision
        runtime.store.save(state)
        return { board: updated, accepted: task.key }
      }
      case 'preview': {
        const ticket = review(frame, board, input.task, input.kind)
        for (const [id, prior] of previews) if (prior.key === ticket.key) previews.delete(id)
        previews.set(ticket.marker, ticket)
        return { board, preview: previewInfo(ticket, board) }
      }
      case 'submit': {
        const ticket = previews.get(input.id)
        if (!ticket) throw new CheckError('changed')
        previews.delete(input.id)
        await submit(frame, board, ticket, runtime)
        const refreshed = await load(state, runtime.lifetime)
        return { board: refreshed.board, outcome: state.jobs[ticket.key].status }
      }
      default: throw new CheckError('invalid')
    }
    runtime.store.save(state)
    if (op === 'calendars') return { board: (await load(state, signal)).board }
    return { board: present(frame, runtime.lab) }
  }

  // Serialize multi-window changes, including read-back and ledger persistence.
  return (input, signal) => {
    const result = queue.then(() => dispatch(input, signal))
    queue = result.catch(() => {})
    return result
  }
}
