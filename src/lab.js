// Opt-in M1 exercises only. This module has no CLI, network or storage.
export function createLab() {
  const actors = {
    wecom: { name: '林晓', person: 'wo_demo_1001', bot: 'demo_bot_9001', org: 'corp_2001' },
    feishu: { name: '陈雨', person: 'ou_demo_1002', app: 'demo_app_9002', org: 'tenant_2002' },
  }
  const records = new Map(Object.keys(actors).map(source => [source, {
    task: { id: 'fixture-' + source, title: '核对样本资料', mine: 'open', other: source === 'wecom' ? 'open' : null },
    events: [],
  }]))
  function runner(source) {
    const user = actors[source]
    const { task } = records.get(source)
    return async args => {
      switch (args.slice(0, 2).join(' ')) {
        case 'identity whoami':
          return { corp_id: user.org, extra_identity_context:
            `授权真人用户身份：名字：${user.name} ID：${user.person} 机器人身份：名字：演练助手 ID：${user.bot}` }
        case 'auth status':
          return { appId: user.app, tenantKey: user.org, identities: { user: {
            verified: true, available: true, userName: user.name, openId: user.person,
          } } }
        case 'calendar schedules': return { schedule_list: [], schedule_list_count: 0 }
        case 'calendar +agenda': return { events: [{ event_id: 'fixture' }] }
        case 'todo list':
        case 'task +get-my-tasks': return { items: task.mine === 'open' ? [task] : [], has_more: false }
        default: throw new Error('Unexpected lab command')
      }
    }
  }
  function simulate(source, args) {
    const { task, events } = records.get(source)
    const field = name => args.includes(name) ? args[args.indexOf(name) + 1] : null
    if (args[0] === 'calendar') {
      const wecom = source === 'wecom'
      const title = field(wecom ? '--subject' : '--summary')
      const start = field(wecom ? '--begin-time' : '--start')
      const end = field(wecom ? '--end-time' : '--end')
      if (!title || !start || !end || args.includes('--attendee-ids') || args.includes('--attendees')) {
        throw new Error('Expected a personal event')
      }
      events.push({ title, start, end })
    } else if (source === 'wecom' && args[1] === 'finish') {
      const [change] = JSON.parse(field('--items'))
      if (change.todo_id === task.id && change.finished_all === false) task.mine = 'done'
    } else if (source === 'feishu' && args[1] === '+complete' && field('--task-id') === task.id && !task.other) {
      task.mine = 'done'
    }
  }
  function matches(source, kind) {
    const { task, events } = records.get(source)
    if (kind === 'tasks') return task.mine === 'done' && task.other === (source === 'wecom' ? 'open' : null)
    if (events.length !== 1) return false
    const { title, start, end } = events[0]
    return title === 'Get To Work · 专注时间演练' && Date.parse(end) - Date.parse(start) === 1800000
  }
  return { runner, simulate, matches, states: { wecom: 'connected', feishu: 'connected' } }
}
