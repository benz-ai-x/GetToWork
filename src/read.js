import { randomUUID } from 'node:crypto'
import { accessSync, constants, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { dayKey, midnight } from './time.js'
import { platforms } from './platforms.js'

// Resolve the vendor distribution relative to the active DSH connector.
// A missing binary must never silently select another account via PATH.
export function executable(profile, source) {
  const manifest = realpathSync(join(profile.dir, 'node_modules', platforms[source].bundle, 'package.json'))
  const resolve = createRequire(manifest).resolve
  const wecom = source === 'wecom'
  const pkg = wecom
    ? createRequire(resolve('@wecom/cli/package.json')).resolve(`@wecom/cli-${process.platform}-${process.arch}/package.json`)
    : resolve('@larksuite/cli/package.json')
  const program = (wecom ? 'wecom-cli' : 'lark-cli') + (process.platform === 'win32' ? '.exe' : '')
  const path = join(dirname(pkg), 'bin', program)
  accessSync(path, constants.X_OK)
  return path
}

export class CheckError extends Error {}

async function collect(stream) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > 1024 * 1024) throw new CheckError('tooLarge')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function runJson(runtime, bin, args, upstream) {
  const signal = AbortSignal.any([upstream, AbortSignal.timeout(15000)])
  const path = await runtime.resolveExecutable(bin, undefined, signal)
  signal.throwIfAborted()
  const proc = runtime.spawn({
    argv: [path, ...args], cwd: homedir(), signal, graceMs: 1500,
    stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  })
  // Never return exception text, raw stdout, platform notices or login URLs.
  const stop = () => { proc.terminate(); proc.stdout.destroy(); proc.stderr.destroy() }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const [out, err, exit] = await Promise.all([collect(proc.stdout), collect(proc.stderr), proc.done])
    signal.throwIfAborted()
    let raw
    try { raw = JSON.parse(out.trim() || err) } catch { throw new CheckError('unavailable') }
    return decode(raw, exit.exitCode)
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    await proc.waitForExit()
  }
}

export function decode(raw, exitCode = 0) {
  const code = String(raw?.errcode ?? raw?.error?.code ?? raw?.code ?? 0)
  const reason = raw?.error?.subtype
  if (code === '850003' || reason === 'token_expired') throw new CheckError('expired')
  if (code === '853006') throw new CheckError('restricted')
  if (['850002', '99991672', '403', '1470403', '1061004'].includes(code) ||
    ['missing_scope', 'insufficient_scope', 'permission_denied'].includes(reason)) throw new CheckError('denied')
  if (exitCode !== 0 || code !== '0' || !raw || raw.ok === false || raw.error || raw.partial) {
    throw new CheckError('unavailable')
  }
  return raw.data ?? raw
}

const id = value => typeof value === 'string' && /^[A-Za-z0-9_@.-]{1,160}$/.test(value) ? value : ''
const label = value => typeof value === 'string' ? value.replace(/[\r\n\t]/g, ' ').trim().slice(0, 60) : ''
const tail = key => '…' + key.slice(-4)

export async function readIdentity(source, run, signal) {
  if (source === 'feishu') {
    const auth = await run(['auth', 'status', '--verify', '--json'], signal)
    const user = auth?.identities?.user
    if (!id(auth?.appId) || !id(user?.openId) || user.verified !== true || user.available !== true ||
        auth.verified === false || (auth.tenantKey && user.tenantKey && auth.tenantKey !== user.tenantKey)) {
      throw new CheckError('identity')
    }
    const scopes = user.scopes ?? user.scope
    const granted = Array.isArray(scopes) ? scopes : typeof scopes === 'string' ? scopes.split(/[ ,]+/) : null
    const grants = granted ? {
      scopes: [...new Set(granted.filter(scope => typeof scope === 'string' && scope))].sort(),
      tasks: granted.includes('task:task:write'),
      calendar: granted.some(scope => ['calendar:calendar', 'calendar:calendar.event:create'].includes(scope)),
    } : undefined
    return { grants, person: user.openId, name: label(user.userName), authority: auth.appId, org: id(auth.tenantKey || user.tenantKey) }
  }
  const raw = await run(['identity', 'whoami'], signal)
  const context = raw?.extra_identity_context
  const person = /授权真人用户身份：\s*名字：((?:(?!ID：|身份：).)+?)\s*ID：([\w@.-]+)(?=\s|$|[，。；）])/su.exec(context)
  const bot = /机器人身份：\s*名字：((?:(?!ID：|身份：).)+?)\s*ID：([\w@.-]+)(?=\s|$|[，。；）])/su.exec(context)
  if (!id(person?.[2]) || !id(bot?.[2]) || person[2] === bot[2]) throw new CheckError('identity')
  const org = id(raw.corp_id) || id(/(?:企业|组织)\s*ID[：:]\s*([\w.-]+)(?=\s|$|[，。；）])/u.exec(context)?.[1])
  return { person: person[2], name: label(person[1]), authority: bot[2], org }
}

export function mask(who) {
  return {
    name: who.name, person: tail(who.person), authority: tail(who.authority),
    org: who.org ? tail(who.org) : null,
  }
}

// M1 tests access only. A successful first page is never a total count.
export function probeArgs(source, kind, now = new Date()) {
  const today = dayKey(now)
  if (source === 'wecom') return kind === 'tasks'
    ? ['todo', 'list', '--status-filter', 'proceed', '--limit', '1']
    : ['calendar', 'schedules', 'list', '--begin-time', today + ' 00:00:00', '--end-time', today + ' 23:59:59']
  const next = midnight(now, 1)
  return kind === 'tasks'
    ? ['task', '+get-my-tasks', '--as', 'user', '--complete=false', '--page-limit', '1', '--json']
    : ['calendar', '+agenda', '--as', 'user', '--start', today, '--end', dayKey(next), '--json']
}

export function reading(source, kind, data) {
  let rows
  if (source === 'wecom') {
    rows = kind === 'tasks' ? data?.items : data?.schedule_list
    const count = kind === 'tasks' ? data?.items_count : data?.schedule_list_count
    if (count === 0 && rows === undefined) rows = []
    if (count !== undefined && rows?.length !== count) return 'incomplete'
  } else {
    rows = data?.items ?? (kind === 'calendar' ? data?.events : data?.tasks) ?? data
  }
  if (!Array.isArray(rows) || (!rows.length && data.has_more)) return 'incomplete'
  return rows.length ? 'readable' : 'empty'
}

// A short-lived ticket connects two deliberate actions: review the masked
// identity and read this service. Backend never accepts account IDs from UI.
export function createChecks() {
  const active = new Map()
  const signature = value => JSON.stringify([value.person, value.authority, value.org])
  function validate(source, token, who) {
    const expected = active.get(source)
    if (!expected || expected.token !== token) throw new CheckError('changed')
    if (expected.expires <= Date.now() || (who && expected.signature !== signature(who))) {
      active.delete(source)
      throw new CheckError('changed')
    }
    return expected
  }
  return {
    reset(source) { active.delete(source) },
    async identify(source, run, signal) {
      active.delete(source)
      const who = await readIdentity(source, run, signal)
      const token = randomUUID()
      active.set(source, { token, signature: signature(who), expires: Date.now() + 300000 })
      return { token, ...mask(who) }
    },
    async verify(source, token, run, signal) {
      validate(source, token)
      try {
        const who = await readIdentity(source, run, signal)
        validate(source, token, who)
        return who
      } catch (error) {
        if (active.get(source)?.token === token) active.delete(source)
        throw error
      }
    },
    async probe(source, token, kind, run, signal, orgConfirmed) {
      if (!['calendar', 'tasks'].includes(kind)) throw new CheckError('invalid')
      const who = await this.verify(source, token, run, signal)
      if (!who.org && orgConfirmed !== true) throw new CheckError('organization')
      let state
      try {
        state = reading(source, kind, await run(probeArgs(source, kind), signal))
      } catch (error) {
        state = error instanceof CheckError ? error.message : 'unavailable'
      }
      await this.verify(source, token, run, signal)
      return { state, checkedAt: new Date().toISOString() }
    },
  }
}
