import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, connections } from '../src/host.js'
import { platforms } from '../src/platforms.js'

function registry(frames) {
  return {
    async *watch() {
      for (const frame of frames) {
        yield {
          accounts: Object.entries(frame).map(([key, phase]) => ({
            packageName: platforms[key]?.bundle ?? key, display: { phase },
            operation: { authorizationUrl: 'https://example.invalid/secret' },
          })),
        }
      }
    },
  }
}

test('retains only the two connector phases and waits for an active check', async () => {
  const stream = registry([{ feishu: 'checking' }, { feishu: 'connected', extra: 'connected' }])
  const ctx = { get: key => key === 'connectorAccounts' && stream }
  assert.deepEqual(await connections(ctx, new AbortController().signal), {
    feishu: 'connected', wecom: 'missing',
  })
})

test('does not report authorization for a missing registry or unknown phase', async () => {
  const signal = new AbortController().signal
  assert.deepEqual(await connections({ get: () => null }, signal), { wecom: 'unknown', feishu: 'unknown' })
  const stream = registry([{ feishu: 'disconnected', wecom: 'unexpected' }])
  assert.deepEqual(await connections({ get: () => stream }, signal), { wecom: 'unknown', feishu: 'disconnected' })
})

test('unregisters the owner route, refuses malformed requests and never caches responses', async () => {
  let route, close
  apply({
    get: () => null,
    connection: { fetch: { register(r) { route = r; return () => { route = undefined } } } },
    effect(fn) { close = fn() },
  })
  const post = (body, type = 'application/json') => route.fetch(new Request('https://example.invalid', {
    method: 'POST', body, headers: { 'Content-Type': type },
  }))
  assert.equal((await post('{')).status, 400)
  assert.equal((await post('{}', 'text/plain')).status, 415)
  assert.equal((await post('{"action":"other"}')).status, 400)
  const status = await post('{"action":"status"}')
  assert.equal(status.headers.get('cache-control'), 'no-store')
  await close()
  assert.equal(route, undefined)
})
