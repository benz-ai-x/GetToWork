import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }

const project = fileURLToPath(new URL('../', import.meta.url))

// One disposable profile per invocation. Never edit the developer's Web profile
// or inherit their model credentials, proxy settings or connector configuration.
export function startDsh({ lab, root = project, port = 0 }) {
  const bin = process.env.DSH_CLI ? resolve(process.env.DSH_CLI) : 'dsh'
  const [exe, ...args] = /\.[cm]?js$/.test(bin) ? [process.execPath, bin] : [bin]
  const home = mkdtempSync(join(tmpdir(), 'get-to-work-'))
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: tmpdir(),
    DSH_HOME: join(home, '.dsh'), DSH_TELEMETRY_DISABLED: '1', LANG: 'zh_CN.UTF-8',
    ...(lab ? { GTW_LAB: '1' } : {}),
  }
  const version = execFileSync(exe, [...args, '--version'], { env, encoding: 'utf8', cwd: home }).trim()
  if (version !== manifest.engines.dsh) {
    throw new Error(`当前 DSH 为 ${version}，请将 DSH_CLI 指向 ${manifest.engines.dsh} 的启动文件。`)
  }
  const profile = join(env.DSH_HOME, 'profiles', 'web')
  const link = join(profile, 'node_modules', manifest.name)
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(root, link, 'junction')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'gtw-isolated', private: true, dependencies: { [manifest.name]: 'link:' + root },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', manifest.name] } },
  }))
  // The dev shell has no need for desktop control or native helpers.
  writeFileSync(join(profile, 'cordis.patch.yml'), '- id: cua-runtime\n  disabled: true\n')
  return spawn(exe, [...args, 'web', '--no-open', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
}

if (import.meta.main) {
  const child = startDsh({ lab: !process.argv.includes('--empty'), port: process.env.PORT || 0 })
  child.stdout.pipe(process.stdout)
  child.stderr.pipe(process.stderr)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal))
  child.on('exit', code => { process.exitCode = code ?? 0 })
}
