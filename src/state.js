import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CheckError } from './read.js'

export const emptyState = () => ({
  pins: {}, calendars: {}, success: {}, plans: {}, jobs: {}, hours: [9, 18], initialized: false,
})

// One owner per DSH profile. Publish a full snapshot with an atomic rename.
// Never treat a corrupt ledger as permission to repeat a remote operation.
export function stateStore(profile, lab) {
  const file = profile?.dir && join(profile.dir, 'get-to-work', lab ? 'lab.json' : 'personal.json')
  let memory = emptyState()
  return {
    load() {
      if (!file) {
        if (!lab) throw new CheckError('storage')
        return structuredClone(memory)
      }
      try {
        const data = JSON.parse(readFileSync(file, 'utf8'))
        for (const key of ['pins', 'calendars', 'plans', 'jobs', 'success']) {
          if (!data[key] || typeof data[key] !== 'object' || Array.isArray(data[key])) throw new CheckError('storage')
        }
        return data
      } catch (error) {
        if (error.code === 'ENOENT') return emptyState()
        throw new CheckError('storage')
      }
    },
    save(data) {
      if (!file) {
        if (!lab) throw new CheckError('storage')
        memory = structuredClone(data)
        return
      }
      try {
        mkdirSync(join(profile.dir, 'get-to-work'), { recursive: true, mode: 0o700 })
        const temp = file + '.' + randomUUID()
        const fd = openSync(temp, 'wx', 0o600)
        try {
          writeFileSync(fd, JSON.stringify(data))
          fsyncSync(fd)
        } finally { closeSync(fd) }
        renameSync(temp, file)
      } catch {
        throw new CheckError('storage')
      }
    },
  }
}
