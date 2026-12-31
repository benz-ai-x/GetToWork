import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRoute } from '../src/host.js'
import { createLab } from '../src/lab.js'
import { CheckError } from '../src/read.js'

function route(lab) {
  const fetch = createRoute({}, new AbortController().signal, lab)
  return async input => {
    const response = await fetch(new Request('https://example.invalid/api/get-to-work', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    }))
    return response.json()
  }
}

async function scenario(source, kind, lab = createLab()) {
  const send = route(lab)
  const { token } = await send({ source, action: 'identify' })
  const post = (action, previewId) => send({ source, kind, token, action, previewId })
  assert.ok(['readable', 'empty'].includes((await post('probe')).state))
  const { previewId } = await post('preview')
  assert.ok(previewId)
  return { lab, post, token, previewId, send }
}

test('live host refuses every exercise action even if the request claims it is isolated', async () => {
  const post = route(null)
  for (const action of ['preview', 'confirm', 'cancel', 'exec']) {
    const result = await post({ action, lab: true, source: 'feishu', kind: 'tasks', argv: ['not-allowed'] })
    assert.deepEqual(result, { error: 'invalid' })
  }
})

for (const source of ['wecom', 'feishu']) {
  for (const kind of ['calendar', 'tasks']) {
    test(`${source} ${kind} requires a fresh review and applies at most once`, async () => {
      const { lab, post, previewId } = await scenario(source, kind)
      assert.equal(lab.matches(source, kind), false)
      assert.equal((await post('cancel', previewId)).state, 'cancelled')
      assert.equal((await post('confirm', previewId)).error, 'changed')
      assert.equal(lab.matches(source, kind), false)
      const next = await post('preview')
      assert.notEqual(next.previewId, previewId)
      const results = await Promise.all([post('confirm', next.previewId), post('confirm', next.previewId)])
      assert.ok(results.some(value => value.state === 'verified'))
      assert.equal(lab.matches(source, kind), true)
      assert.equal(lab.matches(source === 'feishu' ? 'wecom' : 'feishu', kind), false)
      if (kind === 'tasks') assert.equal((await post('probe')).state, 'empty')
    })
  }
}

test('blocks a stale, cross-service or cross-user preview and never accepts arbitrary arguments', async () => {
  const { send, previewId, token, post, lab } = await scenario('wecom', 'tasks')
  assert.equal((await send({ action: 'confirm', source: 'wecom', kind: 'calendar', previewId, token })).error, 'changed')
  await send({ action: 'identify', source: 'wecom' })
  assert.equal((await post('confirm', previewId)).error, 'changed')
  assert.equal(lab.matches('wecom', 'tasks'), false)
  const { token: fresh } = await send({ action: 'identify', source: 'wecom' })
  const frame = { token: fresh, source: 'wecom', kind: 'tasks' }
  await send({ ...frame, action: 'probe' })
  const next = await send({ ...frame, action: 'preview' })
  const actual = await send({ ...frame, action: 'confirm', previewId: next.previewId, argv: ['other'], finished_all: true })
  assert.equal(actual.state, 'verified')
  assert.ok(lab.matches('wecom', 'tasks'))
})

test('verifies a lost receipt by reading the simulated record and never retries blindly', async () => {
  for (const applied of [true, false]) {
    const lab = createLab()
    const change = lab.simulate
    let calls = 0
    lab.simulate = (...args) => {
      ++calls
      if (applied) change(...args)
      throw new Error('timeout')
    }
    const { post, previewId } = await scenario('feishu', 'calendar', lab)
    for (let i = 0; i < 2; i++) {
      assert.equal((await post('confirm', previewId)).state, applied ? 'verified' : 'uncertain')
    }
    assert.equal(calls, 1)
  }
})

test('a second window cannot confirm a preview replaced by a newer one', async () => {
  const { post, previewId, lab } = await scenario('feishu', 'calendar')
  await post('preview')
  assert.equal((await post('confirm', previewId)).error, 'changed')
  assert.equal(lab.matches('feishu', 'calendar'), false)
})

test('a failed access check prevents confirming the previous preview', async () => {
  for (const [source, reason] of [['wecom', 'expired'], ['feishu', 'denied']]) {
    const { post, previewId, lab } = await scenario(source, 'calendar')
    const run = lab.runner(source)
    lab.runner = () => args => {
      if (args[0] === 'calendar') throw new CheckError(reason)
      return run(args)
    }
    assert.equal((await post('probe')).state, reason)
    assert.equal((await post('confirm', previewId)).error, 'changed')
    assert.equal(lab.matches(source, 'calendar'), false)
  }
})
