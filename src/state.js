import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CheckError } from './read.js'

export const emptyState = () => ({
  pins: {}, permissions: {}, calendars: {}, success: {}, plans: {}, jobs: {}, hours: [9, 18], initialized: false,
})

// One owner per DSH profile. Publish a full snapshot with an atomic rename.
// Never treat a corrupt ledger as permission to repeat a remote operation.
export function stateStore(profile, lab) {
  const file = profile?.dir && join(profile.dir, 'get-to-work', lab ? 'lab.json' : 'personal.json')
  let memory = emptyState()
  const versions = new WeakMap()
  function current() {
    try { return readFileSync(file, 'utf8') } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return null
    }
  }
  return {
    load() {
      if (!file) {
        if (!lab) throw new CheckError('storage')
        return structuredClone(memory)
      }
      try {
        const snapshot = current()
        const data = snapshot === null ? emptyState() : JSON.parse(snapshot)
        data.permissions ??= {}
        versions.set(data, snapshot)
        for (const key of ['permissions', 'pins', 'calendars', 'plans', 'jobs', 'success']) {
          if (!data[key] || typeof data[key] !== 'object' || Array.isArray(data[key])) throw new CheckError('storage')
        }
        return data
      } catch (error) {
        throw new CheckError('storage')
      }
    },
    save(data) {
      if (!file) {
        if (!lab) throw new CheckError('storage')
        memory = structuredClone(data)
        return
      }
      const lock = file + '.lock'
      let acquired = false
      try {
        mkdirSync(join(profile.dir, 'get-to-work'), { recursive: true, mode: 0o700 })
        closeSync(openSync(lock, 'wx', 0o600))
        acquired = true
        if (current() !== versions.get(data)) throw new CheckError('changed')
        const snapshot = JSON.stringify(data)
        const temp = file + '.' + randomUUID()
        const fd = openSync(temp, 'wx', 0o600)
        try {
          writeFileSync(fd, snapshot)
          fsyncSync(fd)
        } finally { closeSync(fd) }
        renameSync(temp, file)
        versions.set(data, snapshot)
      } catch (error) {
        if (error instanceof CheckError) throw error
        throw new CheckError('storage')
      } finally {
        if (acquired) unlinkSync(lock)
      }
    },
  }
}
