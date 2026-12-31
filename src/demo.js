import { CheckError } from './read.js'
import { at, midnight, wall } from './time.js'

export const actors = {
  wecom: { name: '林晓', person: 'wo_demo_1001', bot: 'demo_bot_9001', org: 'corp_2001' },
  feishu: { name: '陈雨', person: 'ou_demo_1002', app: 'demo_app_9002', org: 'tenant_2002' },
}

export const modelReply = [{ index: 0, reason: '宿主模拟模型已核对截止时间', risk: '交付窗口将缩短' }]

export function seedDemoPlans(frame) {
  const durations = { quote: 30, brief: 60, 'w-plan': 30, 'w-review': 15 }
  for (const task of frame.tasks) {
    if (durations[task.id]) frame.state.plans[task.key] = { minutes: durations[task.id], priority: task.id === 'quote' }
  }
}

// Same command surface as the official clients. No subprocess or network.
export function demo(now = Date.now()) {
  now = at(now, 9)
  const stamp = date => ({ timestamp: String(date / 1000) })
  const start = (h, m = 0) => at(now, h, m)
  const task = (guid, summary, due) => ({
    guid, summary, members: [{ id: actors.feishu.person, role: 'assignee' }],
    status: 'todo', ...(due && { due: { timestamp: String(due) } }),
    tasklists: [{ tasklist_guid: '客户交付' }], updated_at: '1',
  })
  const todo = (id, title, due) => ({
    todo_id: id, title, user_status: 'accept', status: 'proceed', source: 'group_chat',
    followers: [{ userid: actors.wecom.person, user_status: 'accept' }, { userid: 'wo_demo_1003', user_status: 'accept' }],
    ...(due && { deadline: { type: 'datetime', value: wall(due) } }),
  })
  const teams = task('f-team', '确认跨部门评审结论', start(17))
  teams.members.push({ id: 'ou_demo_other', role: 'assignee' })
  const tasks = {
    feishu: [
      task('quote', '发送客户报价单', start(10, 30)),
      task('brief', '完善产品演示提纲', start(15, 30)),
      teams, task('f-file', '归档项目资料'),
    ],
    wecom: [
      todo('w-review', '核对上周差旅费用', at(midnight(now, -1), 18)),
      todo('w-plan', '整理客户沟通纪要', start(16)),
      todo('w-design', '准备下一轮访谈', at(midnight(now, 2), 12)),
      todo('w-file', '归档项目资料'),
    ],
  }
  const events = {
    wecom: [
      { schedule_id: 'visit', subject: '客户沟通', begin_time: wall(start(9, 45)), end_time: wall(start(10, 30)), location: '线上会议' },
      { schedule_id: 'walk', subject: '设计走查', begin_time: wall(start(14)), end_time: wall(start(14, 45)), location: '会议室 B' },
      { schedule_id: 'next', subject: '项目复盘', begin_time: wall(at(midnight(now, 1), 10)), end_time: wall(at(midnight(now, 1), 11)) },
    ],
    feishu: [
      { event_id: 'product', summary: '产品周会', start_time: stamp(start(10, 15)), end_time: stamp(start(11)), location: { name: '会议室 A' } },
      { event_id: 'sync', summary: '项目进度同步', start_time: stamp(start(16)), end_time: stamp(start(16, 30)) },
    ],
  }
  const flags = { moved: false, missing: false, offline: false, lost: false, denied: false }
  const writes = []
  function change(name) {
    if (!Object.hasOwn(flags, name)) throw new CheckError('invalid')
    flags[name] = !flags[name]
    const visit = events.wecom[0]
    visit.begin_time = wall(flags.moved ? start(9, 15) : start(9, 45))
    visit.end_time = wall(flags.moved ? start(10) : start(10, 30))
  }
  function written(record, reply) {
    writes.push(record)
    if (flags.lost) throw new CheckError('unavailable')
    return reply
  }
  function runner(source, identity) {
    return async args => {
      const [domain, method, verb] = args
      const field = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : null
      if (domain === 'identity' || domain === 'auth') return identity(args)
      if (flags.missing && source === 'wecom' && domain === 'calendar') throw new CheckError('expired')
      if (flags.denied && (verb === 'create' || method === 'finish' || method === '+complete')) throw new CheckError('denied')
      const list = tasks[source]
      const diary = events[source]
      if (domain === 'todo') {
        if (method === 'list') return { items: list.filter(row => row.status === 'proceed') }
        const [item] = JSON.parse(field('--items'))
        const row = list.find(t => t.todo_id === item.todo_id)
        if (method === 'get') return { items: row ? [{ ...row, success: true }] : [] }
        if (method === 'finish' && row && item.finished_all === false) {
          row.user_status = row.followers[0].user_status = 'finished'
          return written({ source, id: item.todo_id }, { items: [{ ...item, success: true }] })
        }
      }
      if (domain === 'task') {
        if (method === 'tasklists' && verb === 'get') {
          const guid = field('--tasklist-guid')
          return { tasklist: { guid, name: guid } }
        }
        if (verb === 'list') return { items: list.filter(row => row.status !== 'done') }
        if (verb === 'get') return { task: list.find(row => row.guid === field('--task-guid')) }
        if (method === '+complete') {
          const row = list.find(t => t.guid === field('--task-id'))
          if (row?.members.length !== 1) throw new CheckError('unsafe')
          row.status = 'done'
          return written({ source, id: row.guid }, {})
        }
      }
      if (domain === 'calendar') {
        if (method === 'calendars') return { calendar_list: [
          { calendar_id: 'home', type: 'primary', role: 'owner', summary: '我的日历' },
          { calendar_id: 'shared', type: 'shared', role: 'reader', summary: '团队日历' },
        ] }
        if (verb === 'list') return { schedule_list: diary }
        if (verb === 'instance_view') return { items: field('--calendar-id') === 'shared' ? [
          { event_id: 'team', summary: '团队开放日', start_time: stamp(start(13)), end_time: stamp(start(14)) },
        ] : diary }
        if (verb === 'get') return source === 'wecom'
          ? { schedule_list: diary.filter(e => e.schedule_id === field('--schedule-ids')) }
          : { event: diary.find(e => e.event_id === field('--event-id')) }
        if (verb === 'create') {
          const body = JSON.parse(field(source === 'wecom' ? '--json' : '--data'))
          if (body.attendees || body.recurrence || body.repeat_rule) throw new CheckError('unsafe')
          const id = 'local-' + (diary.length + 1)
          if (source === 'wecom') diary.push({ ...body, schedule_id: id })
          else diary.push({ ...body, event_id: id })
          return written({ source, id }, source === 'wecom' ? { schedule_id: id } : { event: { event_id: id } })
        }
      }
      throw new Error('Unsupported simulated operation')
    }
  }
  return { now, flags, tasks, events, writes, runner, change }
}
