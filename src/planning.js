import { pendingFor } from './policy.js'
import { CheckError } from './read.js'
import { collides, findSlot, midnight, minute, timeline } from './time.js'

export function requireTask(board, key) {
  const task = board.tasks.find(item => item.key === key)
  if (!task) throw new CheckError('changed')
  return task
}

export function planTask(state, board, input) {
  const task = requireTask(board, input.task)
  const old = task.plan || {}
  if (task.linked || pendingFor(board, task.key)) {
    throw new CheckError('pending')
  }
  if (input.mode === 'unlock' && old.locked) {
    state.plans[task.key] = { ...state.plans[task.key], locked: false }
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
  if (collides(board.events, { start, end }, task.key)) {
    throw new CheckError('conflict')
  }
  state.plans[task.key] = {
    ...next, start, end, locked: !!input.locked, source: task.source, account: state.pins[task.source],
  }
}

// Leave time to read a live suggestion. The isolated scenario uses a fixed clock.
export const planningStart = board => board.lab ? board.now : board.now + 2 * minute

function spaceBefore(gaps, start, limit) {
  return gaps.map(gap => {
    const from = Math.ceil(Math.max(gap.start, start) / minute) * minute
    return { start: from, minutes: Math.floor((Math.min(gap.end, limit) - from) / minute) }
  }).filter(space => space.minutes > 0)
}

export function candidates(board, selection) {
  if (!board.calendarReady) throw new CheckError('incomplete')
  const options = []
  const issues = []
  const start = planningStart(board)
  const gaps = timeline(board.events, board.now, board.hours).gaps
  for (const task of board.tasks) {
    if (!selection.includes(task.source) || pendingFor(board, task.key)) continue
    const minutes = task.plan?.minutes
    const limit = task.due || Infinity
    const reserved = board.events.find(event => event.key === task.key || event.task === task.key)
    if (reserved && reserved.end <= limit && reserved.end > board.now &&
      !collides(board.events, reserved, reserved.key)) continue
    if (task.linked && !reserved) continue
    // Re-check an affected plan without counting its own slot against it.
    const available = reserved ? timeline(board.events.filter(e => e.key !== reserved.key), board.now, board.hours).gaps : gaps
    const space = spaceBefore(available, start, limit)
    const maximum = Math.max(0, ...space.map(gap => gap.minutes))
    let problem
    if (!minutes) problem = 'duration'
    else if (limit < board.now) problem = 'late'
    else if (maximum < minutes) problem = 'short'
    else if (reserved) problem = 'affected'
    if (problem) {
      issues.push({ task: task.key, problem, maximum, total: space.reduce((sum, gap) => sum + gap.minutes, 0) })
    } else {
      const first = space.find(gap => gap.minutes >= minutes)
      options.push({ ...task, earliest: first.start, slack: first.minutes - minutes })
    }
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
    const slot = findSlot(busy, planningStart(board), task.plan.minutes, task.due, board.hours)
    if (!slot) {
      issues.push({ task: task.key, problem: 'taken' })
      continue
    }
    busy.push(slot)
    suggestions.push({ ...slot, task: task.key, reason: entry.reason, risk: entry.risk })
  }
  return suggestions
}
