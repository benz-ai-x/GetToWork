// Opt-in M1 exercises only. This module has no CLI, network or storage.
export function createLab() {
  const actors = {
    wecom: { name: '林晓', person: 'wo_demo_1001', bot: 'demo_bot_9001', org: 'corp_2001' },
    feishu: { name: '陈雨', person: 'ou_demo_1002', app: 'demo_app_9002', org: 'tenant_2002' },
  }
  function runner(source) {
    const user = actors[source]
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
        case 'task +get-my-tasks': return { items: [{ title: '演练待办' }], has_more: false }
        default: throw new Error('Unexpected lab command')
      }
    }
  }
  return { runner, states: { wecom: 'connected', feishu: 'connected' } }
}
