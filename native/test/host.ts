import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Host } from '../../packages/durable-objects/test/host.ts'

export async function notes(fieldbook = false) {
  return start(
    fieldbook
      ? { entry: new URL('./field.ts', import.meta.url).pathname, actors: { SPACES: 'Space' } }
      : { entry: new URL('./actor.ts', import.meta.url).pathname, actors: { NOTEBOOKS: 'Notebook', SESSIONS: 'Sessions' } },
  )
}

export function calendar() {
  return start({ entry: new URL('./calendar-worker.ts', import.meta.url).pathname, actors: { ACCOUNTS: 'Account' } })
}

async function start(script: import('../../packages/durable-objects/test/host.ts').Script) {
  const folder = mkdtempSync(tmpdir() + '/mofu-notes-')
  const clean = () => rmSync(folder, { recursive: true, force: true })
  try {
    const host = await new Host(folder, script).start()
    return {
      server: 'http://' + host.at + '/sync',
      close: () => host.stop().finally(clean),
    }
  } catch (error) {
    clean()
    throw error
  }
}
