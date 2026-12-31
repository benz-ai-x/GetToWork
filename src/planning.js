import { CheckError } from './read.js'
import { findSlot, midnight, minute, overlaps, timeline } from './time.js'

export function requireTask(board, key) {
  const task = board.tasks.find(item => item.key === key)
  if (!task) throw new CheckError('changed')
  return task
}

export function planTask(state, board, input) {
  const task = requireTask(board, input.task)
  const old = task.plan || {}
  if (task.linked || board.jobs.some(job => job.task === task.key && job.status === 'uncertain')) {
    throw new CheckError('pending')
  }
  if (input.mode === 'unlock' && old.locked) {
    state.plans[task.key] = { ...old, locked: false }
    return
  }
  if (old.locked) throw new CheckError('locked')
  if (input.mode === 'remove') {
    state.plans[task.key] = { minutes: old.minutes, priority: old.priority }
    return
  }
  const { minutes, priority } = input
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new CheckError('duration')
  const next = { minutes, priority: !!priority }
  if (input.mode === 'estimate' && !old.start) {
    state.plans[task.key] = next
    return
  }
  if (input.mode !== 'schedule') throw new CheckError('invalid')
  const start = input.start
  const end = start + minutes * minute
  if (!Number.isSafeInteger(start) || start % minute || start < board.now || end > midnight(board.now, 8)) {
    throw new CheckError('range')
  }
  if (task.due && end > task.due && !input.acceptLate) throw new CheckError('late')
  if (!board.calendarReady && !input.acceptMissing) throw new CheckError('incomplete')
  if (board.events.some(event => event.key !== task.key && event.busy !== false && overlaps(event, { start, end }))) {
    throw new CheckError('conflict')
  }
  state.plans[task.key] = { ...next, start, end, locked: !!input.locked }
}

export function candidates(board, selection) {
  if (!board.calendarReady) throw new CheckError('incomplete')
  const tasks = board.tasks.filter(t => selection.includes(t.source) && !t.plan?.start && !t.linked)
  const options = []
  const issues = []
  const gaps = timeline(board.events, board.now, board.hours).gaps
  for (const task of tasks) {
    const minutes = task.plan?.minutes
    const limit = task.due || Infinity
    const space = gaps.map(g => Math.max(0, Math.floor((Math.min(g.end, limit) - Math.max(g.start, board.now)) / minute)))
    const maximum = Math.max(0, ...space)
    let problem
    if (!minutes) problem = 'duration'
    else if (limit < board.now) problem = 'late'
    else if (maximum < minutes) problem = 'short'
    if (problem) issues.push({ task: task.key, problem, maximum, total: space.reduce((sum, n) => sum + n, 0) })
    else options.push(task)
  }
  options.sort((a, b) => Number(!!b.plan.priority) - Number(!!a.plan.priority) ||
    (a.due ?? Infinity) - (b.due ?? Infinity))
  return { options, issues }
}

export function allocate(board, options, ranked, issues) {
  const busy = [...board.events]
  const suggestions = []
  for (const entry of ranked) {
    const task = options[entry.index]
    const slot = findSlot(busy, board.now, task.plan.minutes, task.due, board.hours)
    if (!slot) {
      issues.push({ task: task.key, problem: 'taken' })
      continue
    }
    busy.push(slot)
    suggestions.push({ ...slot, task: task.key, reason: entry.reason, risk: entry.risk })
  }
  return suggestions
}
