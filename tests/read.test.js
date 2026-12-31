import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { CheckError, createChecks, decode, probeArgs, reading, runJson } from '../src/read.js'
import { createLab } from '../src/lab.js'
import { createRoute } from '../src/host.js'
import { platforms } from '../src/platforms.js'

const signal = new AbortController().signal

test('ordinary profiles resolve the bundled CLI and dispatch only fixed read commands', async t => {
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
  const replies = []
  const subprocess = {
    resolveExecutable: async bin => bin,
    spawn({ argv }) {
      calls.push(argv)
      return {
        stdout: Readable.from([Buffer.from(JSON.stringify(replies.shift()))]), stderr: Readable.from([]),
        done: Promise.resolve({ exitCode: 0 }), terminate() {}, waitForExit() {},
      }
    },
  }
  const route = createRoute({ get: key => services[key], subprocess }, signal, null)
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
