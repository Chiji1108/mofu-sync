import { writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'

export async function backup(db: { export(): Promise<Uint8Array> }, destination: string) {
  const snapshot = await db.export()
  using restored = new DatabaseSync(':memory:')
  restored.deserialize(snapshot)
  if (restored.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') {
    throw new Error('Backup failed integrity check')
  }
  await writeFile(destination, snapshot, { flag: 'wx', mode: 0o600 })
}
