import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { platforms, providers, endpoint } from './platforms.js'
import { CheckError, createChecks, executable, runJson } from './read.js'
import { createLab } from './lab.js'
import { rehearsal } from './rehearsal.js'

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

export function createRoute(ctx, lifetime, lab) {
  const checks = createChecks()
  const exercise = lab ? rehearsal(lab) : null
  const snapshot = signal => lab ? lab.states : connections(ctx, signal)
  return async request => {
    const respond = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return respond({ error: 'invalid' }, 415)
    }
    const input = await request.json().catch(() => null)
    const signal = AbortSignal.any([request.signal, lifetime])
    const { source, action, token, kind } = input ?? {}
    try {
      if (action === 'status') {
        const states = await snapshot(signal)
        for (const key of providers) if (states[key] !== 'connected') checks.reset(key)
        return respond({ states, lab: Boolean(lab) })
      }
      const simulating = exercise && ['preview', 'confirm', 'cancel'].includes(action)
      if (!providers.includes(source) || (!simulating && !['identify', 'probe'].includes(action))) {
        return respond({ error: 'invalid' }, 400)
      }
      if ((await snapshot(signal))[source] !== 'connected') {
        checks.reset(source)
        return respond({ error: 'changed' }, 409)
      }
      let run
      if (lab) {
        run = lab.runner(source)
      } else {
        const bin = executable(ctx.get('profileContext'), source)
        run = (args, signal) => runJson(ctx.subprocess, bin, args, signal)
      }
      if (action === 'identify') return respond(await checks.identify(source, run, signal))
      if (simulating) {
        await checks.verify(source, token, run, signal)
        checks.requireRead(source, token, kind)
        return respond(await exercise(input))
      }
      return respond(await checks.probe(source, token, kind, run, signal))
    } catch (error) {
      if (error instanceof CheckError) return respond({ error: error.message }, 409)
      return respond({ error: 'unavailable' }, 503)
    }
  }
}

export function apply(ctx) {
  const lifetime = new AbortController()
  const lab = process.env.GTW_LAB === '1' ? createLab() : null
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: endpoint, methods: ['POST'], requestBody: 'buffered',
      fetch: createRoute(ctx, lifetime.signal, lab),
    })
    return async () => {
      lifetime.abort()
      await dispose()
    }
  })
}
