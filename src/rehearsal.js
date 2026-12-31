import { randomUUID } from 'node:crypto'
import { CheckError } from './read.js'

const summary = 'Get To Work · 专注时间演练'
const wallTime = date => {
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:00`
}

// M1 generates command arguments for contract tests. The only consumer here
// is an in-memory simulator. These arguments cannot reach the host CLI runner.
function operation(source, kind, now) {
  if (kind === 'tasks') {
    const target = 'fixture-' + source
    return {
      title: '完成「核对样本资料」',
      detail: source === 'wecom' ? '仅完成本人部分，保留其他成员进度。' : '唯一负责人为本人，完成这条测试任务。',
      argv: source === 'wecom'
        ? ['todo', 'finish', '--items', JSON.stringify([{ todo_id: target, finished_all: false }])]
        : ['task', '+complete', '--as', 'user', '--task-id', target, '--json'],
    }
  }
  const start = new Date(now)
  start.setDate(start.getDate() + 1)
  start.setHours(10, 0, 0, 0)
  const end = new Date(start.getTime() + 30 * 60000)
  return {
    title: '创建「' + summary + '」',
    detail: `${wallTime(start).slice(0, 16)}–10:30 · ${Intl.DateTimeFormat().resolvedOptions().timeZone} · 仅本人参加`,
    argv: source === 'wecom'
      ? ['calendar', 'schedules', 'create', '--subject', summary, '--begin-time', wallTime(start), '--end-time', wallTime(end)]
      : ['calendar', '+create', '--as', 'user', '--summary', summary, '--start', start.toISOString(), '--end', end.toISOString(), '--json'],
  }
}

export function rehearsal(lab) {
  const pending = new Map()
  const outcomes = new Map()
  return async ({ source, token, action, kind, previewId }) => {
    if (!['calendar', 'tasks'].includes(kind)) throw new CheckError('invalid')
    const key = source + ':' + kind
    if (outcomes.has(key)) return { state: outcomes.get(key) }
    if (action === 'preview') {
      const id = randomUUID()
      const { title, detail, argv } = operation(source, kind, Date.now())
      pending.set(key, { id, token, argv, expires: Date.now() + 120000 })
      return { previewId: id, title, detail }
    }
    const preview = pending.get(key)
    if (!preview || preview.token !== token || preview.id !== previewId || preview.expires <= Date.now()) {
      throw new CheckError('changed')
    }
    pending.delete(key)
    if (action === 'cancel') return { state: 'cancelled' }
    if (action !== 'confirm') throw new CheckError('invalid')
    // Consume the ticket before the first await. Duplicate clicks and lost
    // responses can inspect the recorded result but cannot repeat the write.
    outcomes.set(key, 'pending')
    try {
      await lab.simulate(source, preview.argv)
    } catch {
      // A dropped response does not say whether the change took effect.
    }
    const state = lab.matches(source, kind) ? 'verified' : 'uncertain'
    outcomes.set(key, state)
    return { state }
  }
}
