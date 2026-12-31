import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRoute } from '../src/host.js'
import { stateStore } from '../src/state.js'
import { createLab } from '../src/lab.js'
import { advise, generate } from '../src/advice.js'
import { at, midnight, minute, wall } from '../src/time.js'

function example(t) {
  const profile = mkdtempDisposableSync(join(tmpdir(), 'gtw-board-'))
  t.after(() => profile.remove())
  const lab = createLab()
  const makeRoute = () => createRoute({ get: key => key === 'profileContext' && { dir: profile.path } },
    new AbortController().signal, lab)
  let send = makeRoute()
  let board
  async function call(op, options = {}) {
    const request = new Request('https://example.invalid', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'board', op, revision: board?.revision, ...options }),
    })
    const result = await (await send(request)).json()
    if (result.board) board = result.board
    return result
  }
  return {
    call, lab,
    async reconfirm(source) {
      const { token } = await call('identify', { action: 'identify', source })
      return call('enable', { source, token })
    },
    restart() { send = makeRoute() }, get board() { return board },
    ledger: () => readFileSync(join(profile.path, 'get-to-work/lab.json'), 'utf8'),
    task: id => board.tasks.find(task => task.id === id),
  }
}

test('estimates persist, plans stay local, move and lock, and a late or colliding slot requires correction', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('quote').key
  const schedule = { task, mode: 'schedule', minutes: 30, priority: true, start: c.board.now }
  assert.equal((await c.call('plan', { ...schedule, locked: true })).error, undefined)
  c.restart()
  await c.call('refresh')
  assert.equal(c.task('quote').plan.locked, true)
  assert.ok(!c.ledger().includes('客户报价单'))
  assert.equal((await c.call('plan', schedule)).error, 'locked')
  await c.call('plan', { task, mode: 'unlock' })
  assert.equal((await c.call('plan', { ...schedule, start: c.board.now + 15 * minute })).error, undefined)
  assert.equal((await c.call('plan', { ...schedule, start: at(c.board.now, 10) })).error, 'conflict')
  assert.equal((await c.call('plan', { ...schedule, start: at(c.board.now, 11) })).error, 'late')
  await c.call('plan', { task, mode: 'remove' })
  assert.equal(c.task('quote').plan.start, undefined)
  assert.equal(c.lab.demo.writes.length, 0)
})

test('recomputes the quote after a meeting moves and never accepts the obsolete analysis', async t => {
  const c = example(t)
  await c.call('refresh')
  const ask = () => c.call('advice', { selection: ['feishu'] })
  const { advice } = await ask()
  const task = c.task('quote').key
  assert.equal(advice.suggestions[0].task, task)
  assert.equal(advice.suggestions[0].start, c.board.now)
  assert.equal(advice.suggestions.length <= 3, true)
  assert.ok(advice.issues.some(issue => issue.problem === 'duration'))
  const revision = c.board.revision
  c.lab.demo.change('moved')
  assert.equal((await c.call('accept', { id: advice.id, revision, task })).error, 'changed')
  assert.equal((await c.call('accept', { id: advice.id, task })).error, 'changed')
  const revised = await ask()
  assert.deepEqual(revised.advice.issues.find(issue => issue.task === task),
    { task, maximum: 15, total: 30, problem: 'short' })
  assert.equal(c.lab.demo.writes.length, 0)
})

test('analysis excludes unselected titles and all identifiers, and ignores arbitrary AI dates', async t => {
  const c = example(t)
  await c.call('refresh')
  const runtime = {
    ask: async payload => {
      const raw = JSON.stringify(payload)
      assert.ok(raw.includes('发送客户报价单'))
      assert.ok(!raw.includes('客户沟通') && !raw.includes('企微') && !raw.includes('ou_demo') && !raw.includes('quote'))
      return [{ index: 0, reason: '截止最早', risk: '可能延误', start: 0 }]
    },
  }
  const out = await advise(c.board, ['feishu'], runtime, new AbortController().signal)
  assert.equal(out.suggestions[0].start, c.board.now)
  await assert.rejects(advise(c.board, ['feishu'], { ask: () => [{ index: 999 }] }), /model/)
})

test('the DSH model interface uses one tool-free request and rejects truncated streams', async () => {
  const route = { provider: 'fixture', model: 'demo' }
  let reason = 'stop'
  const ctx = { get: key => key === 'llm' && {
    async prepareCall(config) {
      assert.equal(config.model, 'demo')
      return { config, async *stream(options) {
        assert.equal(options.tools, undefined)
        assert.equal(options.messages.length, 1)
        yield { type: 'text-delta', text: '[{"index":' }
        yield { type: 'text-delta', text: '0}]' }
        yield { type: 'finish', reason: { kind: reason } }
      } }
    },
  } }
  const call = () => generate(ctx, route, {}, new AbortController().signal)
  assert.deepEqual(await call(), [{ index: 0 }])
  reason = 'length'
  await assert.rejects(call(), /model/)
})

test('a missing calendar hides stale events and blocks allocation, while other services remain usable', async t => {
  const c = example(t)
  await c.call('refresh')
  await c.call('demo', { name: 'missing' })
  assert.equal(c.board.calendarReady, false)
  assert.equal(c.board.sources.wecom.access.calendar, 'expired')
  assert.ok(c.board.sources.wecom.last.calendar)
  assert.ok(c.board.events.every(item => item.source === 'feishu'))
  assert.ok(c.task('w-plan'))
  assert.equal((await c.call('advice', { selection: ['feishu'] })).error, 'incomplete')
  await c.call('demo', { name: 'missing' })
  await c.call('demo', { name: 'offline' })
  assert.equal((await c.call('advice', { selection: ['feishu'] })).error, 'model')
  await c.call('disable', { source: 'wecom' })
  assert.ok(c.board.calendarReady && c.board.tasksReady && !c.task('w-plan'))
  assert.equal((await c.call('plan', { task: c.task('quote').key, minutes: 30,
    mode: 'schedule', start: c.board.now })).error, undefined)
})

test('a plan adopted from AI stays local and other valid suggestions can be adopted separately', async t => {
  const c = example(t)
  await c.call('refresh')
  const { advice } = await c.call('advice', { selection: ['feishu', 'wecom'] })
  for (const { task } of advice.suggestions) {
    const result = await c.call('accept', { id: advice.id, task })
    assert.equal(result.accepted, task)
  }
  assert.equal(c.board.events.filter(event => event.local).length, advice.suggestions.length)
  assert.equal(c.lab.demo.writes.length, 0)
})

for (const [source, id] of [['wecom', 'w-plan'], ['feishu', 'quote']]) {
  test(source + ' binds a confirmed personal event, moves it once, retains it after completion, and preserves other owners', async t => {
    const c = example(t)
    await c.call('refresh')
    const task = c.task(id).key
    await c.call('plan', { mode: 'schedule', minutes: 30, start: c.board.now, task })
    const preview = () => c.call('preview', { task, kind: 'calendar' })
    const first = (await preview()).preview
    assert.equal(first.source, source)
    await c.call('cancel', { id: first.id })
    assert.equal((await c.call('submit', { id: first.id })).error, 'changed')
    assert.equal(c.lab.demo.writes.length, 0)
    const chosen = (await preview()).preview
    const results = await Promise.all([1, 2].map(() => c.call('submit', { id: chosen.id, task: 'other', source: 'other' })))
    assert.equal(results.filter(r => r.outcome === 'verified').length, 1)
    assert.equal(c.lab.demo.writes.length, 1)
    assert.equal(c.lab.demo.writes[0].source, source)
    const event = c.lab.demo.events[source].at(-1)
    const start = at(c.board.now, 12)
    if (source === 'wecom') Object.assign(event, { begin_time: wall(start), end_time: wall(start + 30 * minute) })
    else Object.assign(event, { start_time: { timestamp: start / 1000 }, end_time: { timestamp: start / 1000 + 1800 } })
    await c.call('refresh')
    assert.equal(c.board.events.filter(item => item.title === c.task(id).title).length, 1)
    assert.equal(c.board.events.find(item => item.task === task).start, start)
    assert.equal((await preview()).error, 'pending')
    const done = await c.call('preview', { task, kind: 'tasks' })
    assert.equal((await c.call('submit', { id: done.preview.id })).outcome, 'verified')
    assert.ok(!c.task(id))
    assert.equal(c.board.events.filter(item => item.task === task).length, 1)
    assert.equal(c.lab.demo.tasks.wecom.find(t => t.todo_id === 'w-plan').followers[1].user_status, 'accept')
  })
}

test('new versions invalidate confirmation, while ambiguous membership blocks shared task changes', async t => {
  const c = example(t)
  await c.call('refresh')
  const preview = id => c.call('preview', { task: c.task(id).key, kind: 'tasks' })
  assert.equal((await preview('f-team')).error, 'unsafe')
  const { preview: first } = await preview('quote')
  c.lab.demo.tasks.feishu[0].summary = '新的标题'
  assert.equal((await c.call('submit', { id: first.id })).error, 'changed')
  const second = (await preview('quote')).preview
  const run = c.lab.runner
  c.lab.runner = source => async args => {
    const data = await run(source)(args)
    if (source === 'feishu' && args[0] === 'auth') data.identities.user.openId = 'ou_changed'
    return data
  }
  assert.equal((await c.call('submit', { id: second.id })).error, 'changed')
  assert.equal(c.board.sources.feishu.access.tasks, 'changed')
  assert.equal(c.lab.demo.writes.length, 0)
})

test('denied writes remain retryable, lost acknowledgements are read back, and namesakes stay separate', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('w-file').key
  const submit = async () => {
    const { preview } = await c.call('preview', { task, kind: 'tasks' })
    return c.call('submit', { id: preview.id })
  }
  c.lab.demo.change('denied')
  assert.equal((await submit()).outcome, 'failed')
  assert.equal(c.board.jobs[0].error, 'denied')
  assert.equal(c.board.sources.wecom.write.tasks, 'denied')
  assert.equal(c.board.sources.wecom.write.calendar, 'unknown')
  assert.equal((await c.call('preview', { task, kind: 'tasks' })).error, 'denied')
  c.lab.demo.change('denied')
  await c.reconfirm('wecom')
  c.lab.demo.change('lost')
  assert.equal((await submit()).outcome, 'verified')
  assert.equal(c.lab.demo.writes.length, 1)
  assert.equal(c.board.sources.wecom.write.tasks, 'verified')
  assert.ok(c.task('f-file') && !c.task('w-file'))
})

test('unknown calendar outcome survives a process restart and blocks repeat creates', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('quote').key
  await c.call('plan', { mode: 'schedule', task, start: c.board.now, minutes: 30 })
  const target = { task, kind: 'calendar' }
  const { preview } = await c.call('preview', target)
  const run = c.lab.demo.runner
  c.lab.demo.runner = (...params) => args => {
    if (args[2] === 'create') throw new Error('timeout')
    return run(...params)(args)
  }
  assert.equal((await c.call('submit', { id: preview.id })).outcome, 'uncertain')
  c.restart()
  await c.call('refresh')
  assert.equal(c.board.jobs[0].status, 'uncertain')
  assert.equal((await c.call('preview', target)).error, 'pending')
  assert.equal((await c.call('preview', { task, kind: 'tasks' })).error, 'pending')
  assert.equal(c.lab.demo.writes.length, 0)
})

test('replacing a preview revokes the first window, and a lost event response is read back by its marker', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('quote').key
  await c.call('plan', { mode: 'schedule', task, start: c.board.now, minutes: 30 })
  const target = { task, kind: 'calendar' }
  const first = (await c.call('preview', target)).preview
  const next = (await c.call('preview', target)).preview
  assert.equal((await c.call('submit', { id: first.id })).error, 'changed')
  c.lab.demo.change('lost')
  assert.equal((await c.call('submit', { id: next.id })).outcome, 'verified')
  assert.equal(c.lab.demo.writes.length, 1)
})

test('the ordinary route ignores a caller-provided demo flag and never accepts raw command actions', async t => {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'gtw-no-demo-'))
  t.after(() => temp.remove())
  const route = createRoute({ get: key => key === 'profileContext' && { dir: temp.path } },
    new AbortController().signal, null)
  for (const action of ['exec', 'preview', 'cancel', 'confirm', 'board']) {
    const response = await route(new Request('https://example.invalid', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, source: 'feishu', op: 'demo', lab: true, argv: ['arbitrary'] }),
    }))
    assert.deepEqual(await response.json(), { error: 'invalid' })
  }
})

test('rechecks an adopted quote after meetings move without silently rescheduling it', async t => {
  const c = example(t)
  await c.call('refresh')
  const ask = () => c.call('advice', { selection: ['feishu'] })
  const { advice } = await ask()
  const task = c.task('quote').key
  await c.call('accept', { task, id: advice.id })
  await c.call('demo', { name: 'moved' })
  const after = await ask()
  assert.deepEqual(after.advice.issues.find(item => item.task === task),
    { task, problem: 'short', maximum: 15, total: 30 })
  assert.equal(c.task('quote').plan.start, c.board.now)
  assert.ok(!after.advice.suggestions.some(item => item.task === task))
})

test('missing tasks preserve locked slots without leaking titles or showing another account’s data', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('w-plan').key
  const title = c.task('w-plan').title
  await c.call('plan', { task, start: c.board.now, minutes: 30, mode: 'schedule', locked: true })
  const run = c.lab.runner
  c.lab.runner = source => args => {
    if (args[0] === 'todo') throw new Error('offline')
    return run(source)(args)
  }
  await c.call('refresh')
  assert.ok(c.board.calendarReady && !c.board.tasksReady)
  assert.ok(c.board.events.some(item => item.reserved && item.locked))
  assert.ok(!JSON.stringify(c.board).includes(title))
  const quote = c.task('quote').key
  const { advice } = await c.call('advice', { selection: ['feishu'] })
  assert.ok(advice.issues.find(item => item.task === quote && item.maximum === 15))
  assert.equal((await c.call('plan', { task: quote, mode: 'schedule', start: c.board.now, minutes: 30 })).error, 'conflict')
  await c.call('disable', { source: 'wecom' })
  assert.ok(!c.board.events.some(item => item.reserved))
})

for (const [source, id] of [['feishu', 'quote'], ['wecom', 'w-plan']]) {
  test(source + ' never infers my completion from a whole task completed by someone else', async t => {
    const c = example(t)
    await c.call('refresh')
    const { preview } = await c.call('preview', { kind: 'tasks', task: c.task(id).key })
    const run = c.lab.runner
    c.lab.runner = key => args => {
      if (args[1] === 'finish' || args[1] === '+complete') {
        if (key === 'feishu') {
          const row = c.lab.demo.tasks.feishu[0]
          row.members[0].id = 'other'
          row.status = 'done'
        } else {
          const row = c.lab.demo.tasks.wecom.find(item => item.todo_id === id)
          row.followers[0].user_status = 'removed'
          row.status = 'finished'
        }
        throw new Error('unknown')
      }
      return run(key)(args)
    }
    assert.equal((await c.call('submit', { id: preview.id })).outcome, 'uncertain')
    assert.equal(c.lab.demo.writes.length, 0)
    assert.equal(c.board.sources[source].write.tasks, 'unknown')
  })
}

test('missing read-back keeps one operation uncertain without blocking other records', async t => {
  const c = example(t)
  await c.call('refresh')
  const { preview } = await c.call('preview', { task: c.task('quote').key, kind: 'tasks' })
  const run = c.lab.runner
  let sent = false
  c.lab.runner = source => args => {
    if (args[1] === '+complete') { sent = true; throw new Error('timeout') }
    if (sent && args[2] === 'get') return {}
    return run(source)(args)
  }
  assert.equal((await c.call('submit', { id: preview.id })).outcome, 'uncertain')
  assert.ok((await c.call('refresh')).board)
  const { advice } = await c.call('advice', { selection: ['feishu'] })
  assert.ok(advice.suggestions.length)
  assert.ok(!advice.suggestions.some(item => item.task === c.task('quote').key))
  assert.ok((await c.call('preview', { task: c.task('w-file').key, kind: 'tasks' })).preview)
  assert.equal(c.board.jobs[0].status, 'uncertain')
})

test('a reopened task returns to the list without reviving a released local plan', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('quote').key
  await c.call('plan', { task, start: c.board.now, minutes: 30, mode: 'schedule' })
  const { preview } = await c.call('preview', { task, kind: 'tasks' })
  await c.call('submit', { id: preview.id })
  assert.ok(!c.task('quote'))
  Object.assign(c.lab.demo.tasks.feishu[0], { status: 'todo', updated_at: '3' })
  await c.call('refresh')
  assert.equal(c.task('quote').key, task)
  assert.equal(c.task('quote').plan?.start, undefined)
  assert.equal(c.board.jobs[0].status, 'reopened')
  assert.ok((await c.call('preview', { task, kind: 'tasks' })).preview)
})

test('a moved event reconciles by receipt after timeout and a later cancellation unlocks the task', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('quote').key
  await c.call('plan', { task, start: c.board.now, minutes: 30, mode: 'schedule' })
  const { preview } = await c.call('preview', { task, kind: 'calendar' })
  c.lab.demo.change('lost')
  const run = c.lab.runner
  c.lab.runner = source => args => {
    if (c.lab.demo.writes.length && args[2] === 'instance_view') throw new Error('timeout')
    return run(source)(args)
  }
  assert.equal((await c.call('submit', { id: preview.id })).outcome, 'uncertain')
  const event = c.lab.demo.events.feishu.at(-1)
  assert.equal(event.visibility, 'default')
  event.start_time.timestamp = at(c.board.now, 12) / 1000
  event.end_time.timestamp = at(c.board.now, 12, 30) / 1000
  c.lab.runner = run
  c.restart()
  await c.call('refresh')
  assert.equal(c.board.jobs[0].status, 'verified')
  assert.equal(c.board.jobs[0].moved, true)
  assert.equal(c.board.events.filter(row => row.task === task || row.key === task).length, 1)
  assert.equal(c.task('quote').plan.start, at(c.board.now, 12))
  event.status = 'cancelled'
  await c.call('refresh')
  assert.equal(c.task('quote').linked, false)
  assert.equal(c.task('quote').plan.start, undefined)
  assert.equal(c.board.jobs[0].status, 'cancelled')
  assert.equal((await c.call('plan', { task, start: c.board.now, minutes: 30, mode: 'schedule' })).error, undefined)
  assert.equal(c.lab.demo.writes.length, 1)
})

test('models receive candidate slack without exposing an excluded meeting', async t => {
  const c = example(t)
  await c.call('refresh')
  const values = []
  const ask = async payload => {
    values.push(payload.items[0].slack)
    assert.equal(payload.items[0].earliest, '09:00')
    assert.ok(!JSON.stringify(payload).includes('客户沟通'))
    return [{ index: 0, reason: '临近截止', risk: '可能延误' }]
  }
  await advise(c.board, ['feishu'], { ask })
  c.lab.demo.events.wecom[0].begin_time = wall(at(c.board.now, 9, 35))
  await c.call('refresh')
  await advise(c.board, ['feishu'], { ask })
  assert.deepEqual(values, [15, 5])
})

test('separate processes cannot overwrite newer reservations and pending receipts', t => {
  const profile = mkdtempDisposableSync(join(tmpdir(), 'gtw-versions-'))
  t.after(() => profile.remove())
  const a = stateStore({ dir: profile.path }, false)
  const b = stateStore({ dir: profile.path }, false)
  const stale = a.load()
  const current = b.load()
  current.jobs.first = { status: 'uncertain' }
  b.save(current)
  assert.throws(() => a.save(stale), /changed/)
  assert.deepEqual(a.load().jobs, current.jobs)
})

test('the list lookup accepts only a membership of the selected task and rechecks the identity', async t => {
  const c = example(t)
  const run = c.lab.runner
  let requests = 0
  c.lab.runner = key => args => {
    if (args[1] !== 'tasklists') return run(key)(args)
    requests++
    return { tasklist: { guid: '客户交付', name: '客户清单', url: 'https://sample.feishu.cn/task/list/1' } }
  }
  await c.call('refresh')
  const task = c.task('quote').key
  assert.equal((await c.call('location', { task, list: 'outside' })).error, 'invalid')
  assert.equal(requests, 0)
  const { location } = await c.call('location', { task, list: '客户交付' })
  assert.equal(location.url, 'https://sample.feishu.cn/task/list/1')
  assert.equal(requests, 1)
})

test('changes in reported write scopes invalidate a preview while leaving unrelated permissions intact', async t => {
  const c = example(t)
  const run = c.lab.runner
  let scopes = ['calendar:calendar', 'task:task:write']
  c.lab.runner = key => async args => {
    const result = await run(key)(args)
    if (args[0] === 'auth') result.identities.user.scopes = scopes
    return result
  }
  await c.call('refresh')
  const task = c.task('quote').key
  const { preview } = await c.call('preview', { task, kind: 'tasks' })
  scopes = ['calendar:calendar', 'task:task:read']
  assert.equal((await c.call('submit', { id: preview.id })).error, 'changed')
  assert.deepEqual(c.board.sources.feishu.write, { calendar: 'granted', tasks: 'denied' })
  assert.equal((await c.call('preview', { task, kind: 'tasks' })).error, 'denied')
  assert.equal(c.lab.demo.writes.length, 0)
})

test('a live suggestion leaves time for confirmation across the minute boundary', async t => {
  const c = example(t)
  await c.call('refresh')
  const board = { ...c.board, lab: false, now: c.board.now + 59000 }
  const { suggestions } = await advise(board, ['feishu'], {
    ask: () => [{ index: 0, reason: '临近截止', risk: '可能延误' }],
  })
  assert.equal(suggestions[0].start, at(c.board.now, 9, 3))
  assert.ok(suggestions[0].start > board.now + 2000)
})

test('a shortened deadline marks an already linked event late without moving it', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('quote').key
  await c.call('plan', { mode: 'schedule', task, start: c.board.now, minutes: 30 })
  const { preview } = await c.call('preview', { task, kind: 'calendar' })
  await c.call('submit', { id: preview.id })
  c.lab.demo.tasks.feishu[0].due.timestamp = String(at(c.board.now, 9, 15))
  await c.call('refresh')
  const linked = c.board.events.find(item => item.task === task)
  assert.equal(linked.late, true)
  assert.equal(linked.start, c.board.now)
  assert.equal(c.lab.demo.writes.length, 1)
})

test('explicitly empty permissions invalidate previews even after both services have verified receipts', async t => {
  const c = example(t)
  const run = c.lab.runner
  let scopes = ['calendar:calendar', 'task:task:write']
  c.lab.runner = source => async args => {
    const response = await run(source)(args)
    if (args[0] === 'auth') response.identities.user.scopes = scopes
    return response
  }
  await c.call('refresh')
  const task = c.task('quote').key
  await c.call('plan', { mode: 'schedule', task, start: c.board.now, minutes: 30 })
  for (const kind of ['calendar', 'tasks']) {
    const { preview } = await c.call('preview', { task, kind })
    assert.equal((await c.call('submit', { id: preview.id })).outcome, 'verified')
  }
  assert.deepEqual(c.board.sources.feishu.write, { calendar: 'verified', tasks: 'verified' })
  const next = { task: c.task('brief').key, kind: 'tasks' }
  const { preview } = await c.call('preview', next)
  scopes = []
  assert.equal((await c.call('submit', { id: preview.id })).error, 'changed')
  assert.deepEqual(c.board.sources.feishu.write, { calendar: 'denied', tasks: 'denied' })
  assert.equal((await c.call('preview', next)).error, 'denied')
  assert.equal(c.lab.demo.writes.length, 2)
})

for (const [source, id] of [['wecom', 'w-plan'], ['feishu', 'quote']]) {
  test(source + ' reserves a verified event on a silent omission and pauses suggestions until recovery', async t => {
    const c = example(t)
    await c.call('refresh')
    const task = c.task(id).key
    await c.call('plan', { task, mode: 'schedule', start: c.board.now, minutes: 30, locked: true })
    const { preview } = await c.call('preview', { task, kind: 'calendar' })
    await c.call('submit', { id: preview.id })
    const row = c.lab.demo.events[source].pop()
    const run = c.lab.runner
    c.lab.runner = key => args => {
      if (key === 'wecom' && source === 'wecom' && (args[0] === 'todo' || args[2] === 'get')) throw new Error('missing')
      return run(key)(args)
    }
    await c.call('refresh')
    assert.equal(c.board.calendarReady, false)
    assert.ok(c.board.events.find(event => event.task === task && event.locked && event.reserved))
    assert.equal((await c.call('advice', { selection: ['feishu', 'wecom'] })).error, 'incomplete')
    const other = c.task(source === 'wecom' ? 'quote' : 'w-plan')
    assert.equal((await c.call('plan', { task: other.key, mode: 'schedule', start: c.board.now,
      minutes: 30, acceptMissing: true })).error, 'conflict')
    c.lab.runner = run
    c.lab.demo.events[source].push(row)
    await c.call('refresh')
    assert.ok(c.board.calendarReady)
    assert.equal(c.board.events.filter(event => event.task === task).length, 1)
    assert.equal(c.board.jobs[0].missing, false)
  })
}

test('a cancellation after moving an event across midnight detaches it on the new day', async t => {
  const c = example(t)
  await c.call('refresh')
  const task = c.task('quote').key
  await c.call('plan', { task, mode: 'schedule', start: c.board.now, minutes: 30 })
  const { preview } = await c.call('preview', { task, kind: 'calendar' })
  await c.call('submit', { id: preview.id })
  const nextDay = midnight(c.board.now, 1)
  const event = c.lab.demo.events.feishu.at(-1)
  event.start_time.timestamp = at(nextDay, 11) / 1000
  event.end_time.timestamp = at(nextDay, 11, 30) / 1000
  await c.call('refresh')
  assert.equal(c.task('quote').plan.start, at(nextDay, 11))
  c.lab.demo.now = at(nextDay, 9)
  event.status = 'cancelled'
  await c.call('refresh')
  assert.equal(c.task('quote').linked, false)
  assert.equal(c.board.jobs[0].status, 'cancelled')
  assert.equal((await c.call('plan', { task, mode: 'remove' })).error, undefined)
})
