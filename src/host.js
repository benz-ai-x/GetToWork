import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { platforms, providers, endpoint } from './platforms.js'

export const name = 'get-to-work'
export const inject = ['connection', 'subprocess']

// Read only the public state of the two official registrations. The registry
// can also carry sign-in URLs, notices and unrelated accounts. Never relay it.
export async function connections(ctx, signal) {
  const registry = ctx.get('connectorAccounts')
  const profile = ctx.get('profileContext')
  const states = { wecom: 'unknown', feishu: 'unknown' }
  if (!registry) return states
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  for await (const { accounts } of registry.watch(deadline)) {
    for (const key of providers) {
      const { bundle } = platforms[key]
      const entry = accounts.find(account => account.packageName === bundle)
      if (!entry) {
        const installed = profile?.dir && existsSync(join(profile.dir, 'node_modules', bundle, 'package.json'))
        states[key] = installed ? 'inactive' : 'missing'
        continue
      }
      const { phase, failure } = entry.display
      states[key] = !failure && ['connected', 'connecting', 'disconnected', 'checking'].includes(phase)
        ? phase : 'unknown'
    }
    if (!Object.values(states).includes('checking')) break
  }
  return states
}

export function apply(ctx) {
  const lifetime = new AbortController()
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: endpoint, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        const respond = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
        if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
          return respond({ error: 'invalid' }, 415)
        }
        const input = await request.json().catch(() => null)
        const signal = AbortSignal.any([request.signal, lifetime.signal])
        if (input?.action !== 'status') return respond({ error: 'invalid' }, 400)
        try {
          return respond({ states: await connections(ctx, signal) })
        } catch {
          return respond({ error: 'unavailable' }, 503)
        }
      },
    })
    return async () => {
      lifetime.abort()
      await dispose()
    }
  })
}
