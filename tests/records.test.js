import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLab } from '../src/lab.js'
import { demo } from '../src/demo.js'
import { connect, readSource } from '../src/connectors.js'
import { taskRecord, uniqueTasks } from '../src/records.js'
import { at, dueGroup, findSlot, midnight, minute, parseTime, timeline } from '../src/time.js'

const now = new Date(2026, 11, 31, 9).getTime()
const hour = (h, m) => at(now, h, m)
const event = (key, start, end, extra) => ({ key, start, end, ...extra })
const session = (lab, source) => connect(source, lab.runner(source, createLab().runner(source)))

test('an overlapping pair conflicts for 15 minutes while a later change fragments the last half hour', async () => {
  const lab = demo(now)
  const snapshot = async () => (await Promise.all(['wecom', 'feishu'].map(async source =>
    readSource(await session(lab, source), now)))).flatMap(result => result.events)
  const events = await snapshot()
  const conflicts = timeline(events, now).conflicts
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].end - conflicts[0].start, 15 * minute)
  assert.deepEqual(findSlot(events, now, 30, hour(10, 30)), { start: now, end: hour(9, 30) })
  lab.change('moved')
  const moved = await snapshot()
  assert.equal(findSlot(moved, now, 30, hour(10, 30)), null)
  assert.deepEqual(timeline(moved, now).gaps.slice(0, 2), [
    { start: now, end: hour(9, 15) }, { start: hour(10), end: hour(10, 15) },
  ])
})

test('clips overnight events, merges nested occupancy, ignores transparent events and allows adjoining slots', () => {
  const items = [
    event('night', midnight(now, -1), hour(10)),
    event('inner', hour(9, 15), hour(9, 45)), event('next', hour(10), hour(11)),
    event('free', hour(8), hour(14), { busy: false }),
  ]
  const result = timeline(items, now)
  assert.equal(result.events[0].before, true)
  assert.equal(result.conflicts.length, 1)
  assert.deepEqual(result.gaps, [{ start: hour(11), end: hour(18) }])
  assert.deepEqual(timeline([...items, event('away', midnight(now), midnight(now, 1), { allDay: true })], now).gaps, [])
  assert.equal(parseTime('2026-12-31 09:00:00', { timezone_id: 'Asia/Shanghai' }), Date.UTC(2026, 11, 31, 1))
  assert.equal(parseTime('2026-04-04 03:00:00', { timezone_offset: 3600 }), Date.UTC(2026, 3, 4, 2))
  assert.equal(parseTime('2026-12-31'), midnight(now))
  assert.deepEqual([now - 1, hour(17), midnight(now, 1), null].map(x => dueGroup(x, now)), ['overdue', 'today', 'later', 'none'])
})

test('filters cancelled occurrences and supports additional calendars without silently dropping revoked scopes', async () => {
  const lab = demo(now)
  const s = await session(lab, 'feishu')
  lab.events.feishu[0].status = 'cancelled'
  const data = await readSource(s, now, ['shared'])
  assert.deepEqual(data.events.map(e => e.id), ['sync', 'team'])
  const changed = await readSource(s, now, ['not-available'])
  assert.equal(changed.access.calendar, 'scope')
  assert.equal(changed.events.length, 0)
  assert.equal(changed.access.tasks, 'ok')
})

test('paginates the assigned task list, preserves list locations, excludes finished shares and keeps namesakes', async () => {
  const lab = demo(now)
  const f = await session(lab, 'feishu')
  const w = await session(lab, 'wecom')
  const run = f.invoke
  const quote = lab.tasks.feishu[0]
  f.invoke = async args => args[0] !== 'task' ? run(args) : args.includes('page2')
    ? { items: [{ ...quote, tasklists: [{ tasklist_guid: '日常' }] }] }
    : { items: lab.tasks.feishu, page_token: 'page2', has_more: true }
  const ft = (await readSource(f, now)).tasks
  assert.equal(ft.length, 4)
  assert.deepEqual(ft.find(item => item.id === 'quote').lists, ['客户交付', '日常'])
  const wt = (await readSource(w, now)).tasks
  assert.equal(uniqueTasks([...ft, ...wt]).filter(t => t.title === '归档项目资料').length, 2)
  const row = lab.tasks.wecom[0]
  row.followers[0].user_status = 'finished'
  assert.equal(taskRecord(w, row).done, false)
  assert.equal(uniqueTasks([taskRecord(w, row)]).length, 0)
  f.invoke = async args => args[0] !== 'task' ? run(args) : { items: [quote], page_token: 'repeat', has_more: true }
  const broken = await readSource(f, now)
  assert.equal(broken.access.tasks, 'incomplete')
  assert.equal(broken.access.calendar, 'ok')
  assert.deepEqual(broken.tasks, [])
})

test('board dates, editor and work hours use the host zone even for a different browser day', async () => {
  const time = await import('../src/time.js?browser-zone')
  const instant = Date.UTC(2026, 11, 31, 1)
  for (const [zone, date, clock] of [['Asia/Shanghai', '2026-12-31', '09:00'], ['America/Los_Angeles', '2026-12-30', '17:00']]) {
    time.setBoardZone(zone)
    assert.equal(time.dayKey(instant), date)
    assert.equal(time.clock(instant), clock)
    assert.equal(time.inputTime(date, clock), instant)
    assert.equal(time.clock(time.midnight(instant)), '00:00')
    assert.equal(time.timeline([], instant).gaps[0].start, time.inputTime(date, '09:00'))
  }
  assert.equal(time.inputTime('2026-03-08', '02:30'), NaN)
  const start = time.inputTime('2026-03-08', '00:00')
  assert.equal(time.midnight(start, 1) - start, 23 * 3600000)
})

test('the first bookable minute starts after a meeting ending partway through a minute', () => {
  const result = findSlot([event('odd', now, now + 30000)], now, 30, hour(10))
  assert.equal(result.start, now + minute)
})

test('preserves allowed list links and section locations for a deduplicated task', async () => {
  const lab = demo(now)
  const s = await session(lab, 'feishu')
  const entry = lab.tasks.feishu[0]
  const atList = (tasklist_guid, section_guid, url) => taskRecord(s, {
    ...entry, tasklists: [{ tasklist_guid, section_guid, url }],
  })
  const merged = uniqueTasks([atList('a', 'one', 'https://applink.feishu.cn/list'),
    atList('b', 'two', 'https://untrusted.invalid/list')])
  assert.equal(merged.length, 1)
  assert.deepEqual(merged[0].locations, [
    { id: 'a', section: 'one', url: 'https://applink.feishu.cn/list' },
    { id: 'b', section: 'two', url: null },
  ])
})
