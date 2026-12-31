import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelReply } from '../src/demo.js'
import manifest from '../package.json' with { type: 'json' }

const project = fileURLToPath(new URL('../', import.meta.url))

function linkPackage(profile, name, root) {
  const link = join(profile, 'node_modules', name)
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(resolve(root), link, 'junction')
}

function isolatedProfile({ desktop, lab, root, mock, prepare }) {
  const home = mkdtempSync(join(tmpdir(), 'get-to-work-'))
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, ZDOTDIR: home, TMPDIR: tmpdir(),
    DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents'),
    DSH_TELEMETRY_DISABLED: '1', LANG: 'zh_CN.UTF-8', ...(lab ? { GTW_LAB: '1' } : {}),
  }
  const profile = join(env.DSH_HOME, 'profiles', desktop ? 'desktop' : 'web')
  linkPackage(profile, manifest.name, root)
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
  if (desktop) bundles.push('@deepseek-ai/dsh-desktop-host')
  const dependencies = { [manifest.name]: 'link:' + resolve(root) }
  // The demo has no need for desktop control. Model integration tests use
  // only the official, local, keyless mock adapter.
  // DSH can resolve the system Documents folder independently of HOME.
  let patch = '- id: cua-runtime\n  disabled: true\n- id: locale\n  config:\n    preference: zh\n' +
    '- id: workspace-controller\n  config:\n    documentsDirectory: ' + JSON.stringify(join(home, 'Documents')) + '\n'
  if (lab && mock) {
    const name = '@deepseek-ai/dsh-llm-mock'
    linkPackage(profile, name, mock)
    dependencies[name] = 'link:' + resolve(mock)
    env.GTW_MOCK_MODEL = '1'
    patch += '- id: agent-default-model\n  config:\n    provider: mock\n    model: mock\n' +
      '- insert:\n    - id: gtw-mock\n      name: "@deepseek-ai/dsh-llm-mock"\n      config:\n' +
      `        reply: '${JSON.stringify(modelReply)}'\n`
  }
  if (prepare) {
    patch += prepare(home, (name, directory) => {
      linkPackage(profile, name, directory)
      dependencies[name] = 'link:' + directory
      bundles.push(name)
    })
  }
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'gtw-isolated', private: true, dependencies, dsh: { profile: { bundles: [...bundles, manifest.name] } },
  }))
  writeFileSync(join(profile, 'cordis.patch.yml'), patch)
  return { home, env }
}

function checkVersion(version) {
  if (version.trim() !== manifest.engines.dsh) {
    throw new Error('请使用 DSH ' + manifest.engines.dsh + '，当前版本为 ' + version.trim())
  }
}

export function startDsh({ lab, root = project, port = 0, mock, prepare }) {
  const bin = process.env.DSH_CLI ? resolve(process.env.DSH_CLI) : 'dsh'
  const [exe, ...args] = /\.[cm]?js$/.test(bin) ? [process.execPath, bin] : [bin]
  const { home, env } = isolatedProfile({ lab, root, mock, prepare })
  checkVersion(execFileSync(exe, [...args, '--version'], { env, encoding: 'utf8', cwd: home }))
  return spawn(exe, [...args, 'web', '--no-open', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function startDesktop(root = project) {
  if (process.platform !== 'darwin') throw new Error('此演练启动器用于 macOS。其他系统请使用 npm run dev。')
  const app = join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app', 'Contents')
  checkVersion(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(app, 'Info.plist')], { encoding: 'utf8' }))
  const { home, env } = isolatedProfile({ desktop: true, lab: true, root })
  // A nonsecret placeholder and a closed loopback port keep this profile
  // separate from native sign-in, user credentials and external model traffic.
  Object.assign(env, { GTW_DESKTOP_LAB: '1', DEEPSEEK_BASE_URL: 'http://127.0.0.1:1', DEEPSEEK_API_KEY: 'gtw-local-test-only' })
  console.log('Get To Work · 桌面隔离演练。临时目录', home)
  console.log('如出现预览版说明，点「继续」。请确认页面标有「隔离演练」。')
  const child = spawn(join(app, 'MacOS/DeepSeek Harness'), ['--user-data-dir=' + join(home, 'electron'), '--lang=zh-CN'],
    { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stderr.resume()
  child.stdout.on('data', line => {
    if (String(line).includes('Get To Work desktop board ready')) console.log('桌面看板已读取模拟连接状态。')
  })
  return child
}

if (import.meta.main) {
  const desktop = process.argv.includes('--desktop')
  const child = desktop ? startDesktop(process.env.GTW_PACKED_ROOT) :
    startDsh({ lab: !process.argv.includes('--empty'), port: process.env.PORT || 0 })
  if (!desktop) {
    child.stdout.pipe(process.stdout)
    child.stderr.pipe(process.stderr)
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal))
  child.on('exit', code => { process.exitCode = code ?? 0 })
}
