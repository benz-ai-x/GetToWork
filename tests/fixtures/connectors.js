import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { actors } from '../../src/demo.js'
import { createLab } from '../../src/lab.js'
import { platforms, providers } from '../../src/platforms.js'
import manifest from '../../package.json' with { type: 'json' }

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const save = (file, data) => writeFileSync(file, JSON.stringify(data))

// Each invocation is a separate DSH subprocess. Only the fixture's own JSON
// file persists external changes across calls. No vendor executable is used.
export async function runCommand(home, source, args) {
  assert.equal(process.env.HOME, home)
  if (source === 'wecom' && args[0] === 'auth') {
    assert.deepEqual(args, ['auth', 'show'])
    console.log('Status: authorized\nBot ID: ' + actors.wecom.bot)
    return
  }
  const file = join(home, source + '.json')
  const records = read(file)
  const lab = createLab()
  lab.demo.tasks[source] = records.tasks
  lab.demo.events[source] = records.events
  const result = await lab.runner(source)(args)
  if (args[0] === 'auth') {
    assert.deepEqual(args, ['auth', 'status', '--verify', '--json'])
    result.identities.user.status = 'valid'
    console.log(JSON.stringify(result))
    return
  }
  if (args[0] === 'identity') delete result.corp_id
  if (source === 'feishu') assert.equal(args[args.indexOf('--as') + 1], 'user')
  if (lab.demo.writes.length) {
    records.writes.push(...lab.demo.writes)
    save(file, records)
  }
  console.log(JSON.stringify(source === 'feishu' ? { ok: true, data: result } : { errcode: 0, ...result }))
}

// Copy only built connector code and its public assets. Both the DSH account
// check and the plugin's package resolver must reach the isolated executable.
function stageConnector(home, source, root) {
  const original = resolve(root, source)
  const directory = join(home, 'connectors', source)
  const metadata = read(join(original, 'package.json'))
  assert.equal(metadata.name, platforms[source].bundle)
  assert.equal(metadata.version, manifest.engines.dsh)
  for (const path of ['lib/index.js', 'skills', 'locale', 'icon.svg', 'package.json', 'cordis.patch.yml']) {
    cpSync(join(original, path), join(directory, path), { recursive: true })
  }
  const modules = join(directory, 'node_modules')
  mkdirSync(modules)
  const dependencies = source === 'feishu' ? ['@deepseek-ai', 'zod', 'yaml'] : ['@deepseek-ai']
  for (const name of dependencies) symlinkSync(join(original, 'node_modules', name), join(modules, name))

  const wecom = source === 'wecom'
  const cli = wecom ? '@wecom/cli-' + process.platform + '-' + process.arch : '@larksuite/cli'
  const file = join(modules, cli, 'bin', wecom ? 'wecom-cli' : 'lark-cli')
  mkdirSync(dirname(file), { recursive: true })
  if (wecom) {
    mkdirSync(join(modules, '@wecom/cli'))
    save(join(modules, '@wecom/cli/package.json'), { name: '@wecom/cli' })
  }
  save(join(modules, cli, 'package.json'), { name: cli, type: 'module' })
  writeFileSync(file, [
    '#!' + process.execPath,
    'import { runCommand } from ' + JSON.stringify(import.meta.url),
    'await runCommand(' + JSON.stringify(home) + ', ' + JSON.stringify(source) + ', process.argv.slice(2))',
  ].join('\n') + '\n', { mode: 0o700 })
  return { directory, bin: dirname(file) }
}

export function connectorFixture(root) {
  let home
  const file = source => join(home, source + '.json')
  return {
    prepare(temp, register) {
      home = temp
      const { demo } = createLab()
      let config = ''
      for (const source of providers) {
        const { directory, bin } = stageConnector(home, source, root)
        save(file(source), { tasks: demo.tasks[source], events: demo.events[source], writes: [] })
        register(platforms[source].bundle, directory)
        config += '- id: ' + source + '\n  config:\n    binDir: ' + JSON.stringify(bin) + '\n'
        if (source === 'wecom') config += '    skillsDir: ' + JSON.stringify(join(directory, 'skills')) + '\n'
      }
      return config
    },
    read: source => read(file(source)),
    moveLastEvent(source) {
      const records = read(file(source))
      const event = records.events.at(-1)
      // Shift the exact value the host wrote. Do not use the test runner's TZ.
      if (source === 'wecom') {
        const later = time => new Date(Date.parse(time.replace(' ', 'T') + 'Z') + 900000)
          .toISOString().slice(0, 19).replace('T', ' ')
        event.begin_time = later(event.begin_time)
        event.end_time = later(event.end_time)
      } else {
        for (const time of [event.start_time, event.end_time]) {
          time.timestamp = String(Number(time.timestamp) + 900)
        }
      }
      save(file(source), records)
      return records.writes.at(-1).id
    },
  }
}
