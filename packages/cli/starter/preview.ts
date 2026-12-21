// Run the generated sample on a consistent copy, including committed WAL pages.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

const { values: { from, client = 'typescript' } } = parseArgs({
  options: { from: { type: 'string' }, client: { type: 'string' } },
})
const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts
const script = client === 'typescript' ? 'start' : client
const choices = ['typescript', 'swift', 'kotlin', 'rust'].filter(name => name === 'typescript' || Object.hasOwn(scripts, name))
if (!from || !choices.includes(client)) {
  console.error('Use pnpm preview --from <database> [--client ' + choices.join('|') + ']')
  process.exit(1)
}

const directory = mkdtempSync(join(tmpdir(), 'mofu-sample-'))
try {
  const snapshot = join(directory, 'sample.sqlite')
  {
    using db = new DatabaseSync(from, { readOnly: true, allowExtension: false })
    await backup(db, snapshot)
  }
  const result = spawnSync('pnpm', ['run', script], {
    stdio: 'inherit',
    env: { ...process.env, MOFU_PREVIEW_SNAPSHOT: snapshot },
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  rmSync(directory, { recursive: true, force: true, maxRetries: 4 })
}
