import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { CheckError, createChecks, decode, probeArgs, reading, runJson } from '../src/read.js'
import { at, midnight } from '../src/time.js'
import { createLab } from '../src/lab.js'
import { createRoute } from '../src/host.js'
import { platforms } from '../src/platforms.js'

const signal = new AbortController().signal

function ordinaryProfile(t, respond) {
  const profile = mkdtempDisposableSync(join(tmpdir(), 'gtw-cli-'))
  t.after(() => profile.remove())
  const dir = realpathSync(profile.path)
  const wecomCli = `@wecom/cli-${process.platform}-${process.arch}`
  function fixture(name, program) {
    const root = join(dir, 'node_modules', name)
    mkdirSync(join(root, 'bin'), { recursive: true })
    writeFileSync(join(root, 'package.json'), '{}')
    if (!program) return
    const path = join(root, 'bin', program + (process.platform === 'win32' ? '.exe' : ''))
    writeFileSync(path, '', { mode: 0o700 })
    return path
  }
  const accounts = Object.values(platforms).map(({ bundle }) => {
    fixture(bundle)
    return { packageName: bundle, display: { phase: 'connected' } }
  })
  fixture('@wecom/cli')
  const bins = { wecom: fixture(wecomCli, 'wecom-cli'), feishu: fixture('@larksuite/cli', 'lark-cli') }
  const services = { profileContext: { dir }, connectorAccounts: { async *watch() { yield { accounts } } } }
  const calls = []
  const subprocess = {
    resolveExecutable: async bin => bin,
    spawn({ argv }) {
      calls.push(argv)
      const source = Object.keys(bins).find(key => bins[key] === argv[0])
      assert.ok(source)
      const response = async function* () {
        yield Buffer.from(JSON.stringify(await respond(source, argv.slice(1))))
      }
      return {
        stdout: Readable.from(response()), stderr: Readable.from([]),
        done: Promise.resolve({ exitCode: 0 }), terminate() {}, waitForExit() {},
      }
    },
  }
  const route = createRoute({ get: key => services[key], subprocess }, signal, null)
  return { route, calls, bins }
}

test('ordinary profiles resolve the bundled CLI and dispatch only fixed read commands', async t => {
  const replies = []
  const { route, calls, bins } = ordinaryProfile(t, () => replies.shift())
  for (const source of Object.keys(bins)) {
    const post = async (action, token) => (await route(new Request('https://example.invalid', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source, token, action, kind: 'tasks', argv: ['ignored'] }),
    }))).json()
    const identify = source === 'wecom' ? ['identity', 'whoami'] : ['auth', 'status', '--verify', '--json']
    const user = await createLab().runner(source)(identify)
    replies.push(user, user, { items: [{ title: 'private' }] }, user)
    const identity = await post('identify')
    assert.ok(identity.token)
    const result = await post('probe', identity.token)
    assert.equal(result.state, 'readable')
    assert.ok(!JSON.stringify(result).includes('private'))
    assert.deepEqual(await post('confirm', identity.token), { error: 'invalid' })
    const expected = [identify, identify, probeArgs(source, 'tasks'), identify]
    assert.deepEqual(calls.splice(0), expected.map(args => [bins[source], ...args]))
  }
})

test('selects user scope, first-page samples and local dates at a year boundary', () => {
  const now = new Date(2026, 11, 31, 23, 0)
  assert.deepEqual(probeArgs('feishu', 'calendar', now), [
    'calendar', '+agenda', '--as', 'user', '--start', '2026-12-31', '--end', '2027-01-01', '--json',
  ])
  assert.ok(probeArgs('feishu', 'tasks').includes('--complete=false'))
  assert.ok(probeArgs('wecom', 'calendar', now).includes('2026-12-31 23:59:59'))
  assert.equal(probeArgs('wecom', 'tasks').at(-1), '1')
})

test('distinguishes empty, partial, denied and expired results', () => {
  assert.equal(reading('wecom', 'tasks', { items_count: 0 }), 'empty')
  assert.equal(reading('wecom', 'calendar', { schedule_list_count: 2, schedule_list: [] }), 'incomplete')
  assert.equal(reading('feishu', 'tasks', { items: [], has_more: true }), 'incomplete')
  assert.equal(reading('feishu', 'calendar', {}), 'incomplete')
  for (const [errcode, message] of [[850003, 'expired'], [853006, 'restricted'], [850002, 'denied'], [99991672, 'denied']]) {
    assert.throws(() => decode({ errcode, help_message: 'secret' }, 1), { message })
  }
  assert.throws(() => decode({ ok: true, partial: true }), CheckError)
  assert.throws(() => decode({ ok: true }, null), CheckError)
})

test('refuses mixed tenants and missing WeCom authorization before reading content', async () => {
  const checks = createChecks()
  const auth = await createLab().runner('feishu')(['auth', 'status'])
  auth.identities.user.tenantKey = 'other'
  await assert.rejects(checks.identify('feishu', async () => auth, signal), /identity/)
  await assert.rejects(checks.identify('wecom', async () => ({ bot_id: 'solo' }), signal), /identity/)
})

test('rejects an identity changed during a read and rejects a replaced check', async () => {
  const checks = createChecks()
  const run = createLab().runner('feishu')
  const { token } = await checks.identify('feishu', run, signal)
  let changed = false
  const switched = async args => {
    const data = await run(args)
    if (changed) data.identities.user.openId = 'ou_other'
    if (args[0] === 'task') changed = true
    return data
  }
  await assert.rejects(checks.probe('feishu', token, 'tasks', switched, signal), /changed/)
  await checks.identify('feishu', run, signal)
  await assert.rejects(checks.probe('feishu', token, 'tasks', run, signal), /changed/)
})

test('a revoked calendar leaves tasks usable and can be checked again after recovery', async () => {
  const lab = createLab()
  const run = lab.runner('wecom')
  let revoked = true
  lab.runner = () => args => {
    if (args[0] === 'calendar' && revoked) throw new CheckError('expired')
    return run(args)
  }
  const fetch = createRoute({}, signal, lab)
  const post = async body => (await fetch(new Request('https://example.invalid', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, source: 'wecom' }),
  }))).json()
  const identity = await post({ action: 'identify' })
  assert.equal(identity.person, '…1001')
  assert.ok(!JSON.stringify(identity).includes('wo_demo'))
  const probe = kind => post({ action: 'probe', kind, token: identity.token })
  assert.equal((await probe('calendar')).state, 'expired')
  assert.equal((await probe('tasks')).state, 'readable')
  revoked = false
  lab.demo.events.wecom = []
  assert.equal((await probe('calendar')).state, 'empty')
})

test('host subprocess transport limits output and discards diagnostics', async () => {
  const runtime = (out, exitCode) => ({
    resolveExecutable: async bin => bin,
    spawn({ argv }) {
      assert.deepEqual(argv, ['/fixture', 'identity', 'whoami'])
      return {
        stdout: Readable.from([Buffer.from(out)]), stderr: Readable.from([Buffer.from('sensitive')]),
        done: Promise.resolve({ exitCode }), terminate() {}, waitForExit() {},
      }
    },
  })
  const invoke = (out, code) => runJson(runtime(out, code), '/fixture', ['identity', 'whoami'], signal)
  assert.deepEqual(await invoke('{"ok":true,"data":{"x":1}}', 0), { x: 1 })
  await assert.rejects(invoke('sensitive', 1), { message: 'unavailable' })
  await assert.rejects(invoke('x'.repeat(1048577), 0), { message: 'tooLarge' })
})

test('the normal route binds both managed CLI identities, previews and reads back personal writes without real processes', async t => {
  const fixture = createLab()
  const { route, calls } = ordinaryProfile(t, async (source, args) => {
    const data = await fixture.runner(source)(args)
    return source === 'feishu' ? { ok: true, data } : { errcode: 0, ...data }
  })
  let board
  async function call(op, params = {}) {
    const result = await (await route(new Request('https://example.invalid', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'board', op, revision: board?.revision, ...params }),
    }))).json()
    assert.ok(!result.error, op + ' ' + (result.error || ''))
    if (result.board) board = result.board
    return result
  }
  await call('refresh')
  assert.ok(!board.lab && !board.tasks.length)
  for (const source of ['wecom', 'feishu']) {
    const { token } = await call('identify', { action: 'identify', source })
    await call('enable', { token, source })
  }
  for (const [source, hour] of [['wecom', 13], ['feishu', 14]]) {
    const task = board.tasks.find(row => row.source === source && !row.due).key
    const start = at(midnight(board.now, 1), hour)
    await call('plan', { mode: 'schedule', task, start, minutes: 30 })
    for (const kind of ['calendar', 'tasks']) {
      const { preview } = await call('preview', { task, kind })
      assert.equal(preview.source, source)
      const result = await call('submit', { id: preview.id, source: 'injected', task: 'ignored' })
      assert.equal(result.outcome, 'verified')
    }
    assert.equal(board.tasks.some(row => row.key === task), false)
    assert.equal(board.events.filter(row => row.task === task && row.start === start).length, 1)
  }
  assert.equal(fixture.demo.writes.length, 4)
  assert.ok(calls.every(args => !args.includes('injected') && !args.includes('ignored')))
})

test('WeCom preserves punctuation in the actor ID and requires manual organization confirmation when missing', async () => {
  const checks = createChecks()
  const run = async args => args[0] === 'identity' ? {
    extra_identity_context: '授权真人用户身份：名字：甲 ID：demo.a@x 机器人身份：名字：乙 ID：bot',
  } : { items: [] }
  const who = await checks.identify('wecom', run, signal)
  assert.equal(who.person, '….a@x')
  assert.equal(who.org, null)
  await assert.rejects(checks.probe('wecom', who.token, 'tasks', run, signal), /organization/)
  assert.equal((await checks.probe('wecom', who.token, 'tasks', run, signal, true)).state, 'empty')
})
