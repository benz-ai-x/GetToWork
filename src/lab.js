import { actors, demo } from './demo.js'

export function createLab() {
  const fixture = demo()
  function runner(source) {
    const user = actors[source]
    const run = fixture.runner(source, async args => {
      if (args[0] === 'identity') {
        return { corp_id: user.org, extra_identity_context:
          `授权真人用户身份：名字：${user.name} ID：${user.person} 机器人身份：名字：演练助手 ID：${user.bot}` }
      }
      return { appId: user.app, tenantKey: user.org, identities: { user: {
        verified: true, available: true, userName: user.name, openId: user.person,
      } } }
    })
    return args => {
      if (args[1] === '+agenda') return { events: fixture.events.feishu }
      if (args[1] === '+get-my-tasks') return run(['task', 'tasks', 'list'])
      return run(args)
    }
  }
  return { runner, demo: fixture, states: { wecom: 'connected', feishu: 'connected' } }
}
