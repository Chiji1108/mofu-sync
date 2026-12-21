import { chmodSync, constants, copyFileSync, existsSync, linkSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'

/** The source stays read-only. SQLite includes committed WAL pages and
 * excludes unfinished transactions, even when another app is still open. */
export async function onlineCopy(path: string, destination: string) {
  using source = new DatabaseSync(path, { readOnly: true, allowExtension: false })
  source.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
  await backup(source, destination)
}

/** Keep partial files private. Publish only after SQLite closes the copy. */
export async function saveBackup(path: string, destination: string) {
  const check = () => {
    if (/-(wal|shm|journal)$/i.test(destination) || ['', '-wal', '-shm', '-journal'].some(s => existsSync(destination + s)))
      throw new Error('Choose an unused output filename without SQLite journal or WAL files.')
  }
  check()
  const folder = mkdtempSync(join(dirname(destination), '.mofu-backup-'))
  const file = join(folder, 'backup.sqlite')
  try {
    await onlineCopy(path, file)
    {
      using copy = new DatabaseSync(file, { allowExtension: false })
      copy.exec('PRAGMA trusted_schema=OFF')
      if (copy.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode !== 'delete')
        throw new Error('Could not make a standalone database.')
      if (copy.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
        throw new Error('The backup failed SQLite quick_check. Verify the source database.')
    }
    chmodSync(file, 0o600)
    check()
    try {
      linkSync(file, destination)
    } catch (error) {
      // Removable media may not support links. Still use exclusive create.
      if (!['ENOTSUP', 'EPERM', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      copyFileSync(file, destination, constants.COPYFILE_EXCL)
    }
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 4 })
  }
}
