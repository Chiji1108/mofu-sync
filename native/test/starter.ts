// Build outside the checkout. The app must resolve every dependency on
// its own, including when the output path contains a space.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const root = join(import.meta.dirname, '../..')
const starter = join(root, 'packages/cli/starter/create.ts')
const native = ['swift', 'kotlin', 'rust']
const selected = process.argv.slice(2)
if (!selected.length) selected.push(...native)
for (const language of selected) assert(native.includes(language), 'Choose swift, kotlin or rust')
const temp = mkdtempSync(join(tmpdir(), 'mofu-starter-'))
const env = { ...process.env, CARGO_TARGET_DIR: join(temp, 'build') }

function app(name: string, ...flags: string[]) {
  const cwd = join(temp, name)
  execFileSync(process.execPath, [starter, cwd, '--native', ...flags], { cwd: temp, env })
  return (script: string) => execFileSync('pnpm', ['run', script], { cwd, env, encoding: 'utf8' })
}

try {
  const tasks = app('New tasks')
  for (const language of ['start', ...selected]) {
    const file = language === 'start' ? 'tasks.sqlite' : 'tasks-' + language + '.sqlite'
    assert.match(tasks(language), /Buy tea/)
    assert.match(tasks(language), /Buy tea/)
    using db = new DatabaseSync(join(temp, 'New tasks', file), { readOnly: true })
    assert.equal(db.prepare('SELECT count(*) AS n FROM todos').get()?.n, 1)
    console.log(language, 'upserted and reopened its own SQLite file')
  }

  const source = join(temp, 'old app.sqlite')
  {
    using db = new DatabaseSync(source)
    db.exec(`CREATE TABLE bookmarks(url TEXT NOT NULL, owner TEXT NOT NULL, rating INTEGER, PRIMARY KEY(owner, url)) WITHOUT ROWID;
      INSERT INTO bookmarks VALUES('private-url', 'user', 3)`)
  }
  const original = readFileSync(source)
  const imported = app('From SQLite', '--from', source)
  for (const language of ['start', ...selected]) {
    const result = imported(language)
    assert.match(result, /bookmarks/)
    assert.doesNotMatch(result, /private-url/)
    assert.deepEqual(readFileSync(source), original)
    assert(!readdirSync(join(temp, 'From SQLite')).some(name => name.includes('.sqlite')))
    console.log(language, 'opened the imported schema in memory')
  }
} finally {
  rmSync(temp, { force: true, recursive: true, maxRetries: 4 })
}
