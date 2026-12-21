// Build outside the checkout. The app must resolve every dependency on
// its own, including when the output path contains a space.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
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
  return (script: string, ...args: string[]) => execFileSync('pnpm', script === 'exec' ? [script, ...args] : ['run', script, ...args], { cwd, env, encoding: 'utf8' })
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

  // Add two optional columns to the existing files. This exercises the
  // actual SwiftPM, Gradle composite and Cargo path dependencies.
  const schema = join(temp, 'New tasks', 'mofu.schema.ts')
  tasks('exec', 'mofu', 'add', 'rich-text', 'spatial')
  copyFileSync(join(root, 'packages/cli/starter/extended.schema.ts'), schema)
  tasks('exec', 'mofu', 'migrate', '--name', 'body')
  tasks('check')
  for (const language of ['start', ...selected]) {
    assert.match(tasks(language), /Buy tea/)
    const file = language === 'start' ? 'tasks.sqlite' : 'tasks-' + language + '.sqlite'
    using db = new DatabaseSync(join(temp, 'New tasks', file), { readOnly: true })
    const rows = db.prepare('SELECT body, location FROM todos').all()
    assert.deepEqual(rows.map(({ body, location }) => [JSON.parse(String(body)), location]), [[{}, null]])
    console.log(language, 'opened its existing file with rich text and spatial columns')
  }

  const source = join(temp, 'old app.sqlite')
  {
    using db = new DatabaseSync(source)
    db.exec(`CREATE TABLE bookmarks(url TEXT NOT NULL, folder INTEGER REFERENCES folders,
        owner TEXT NOT NULL REFERENCES people(name), rating INTEGER, PRIMARY KEY(owner, url)) WITHOUT ROWID;
      CREATE TABLE people(name TEXT PRIMARY KEY NOT NULL);
      CREATE TABLE folders(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES folders(id));
      INSERT INTO people VALUES('user');
      INSERT INTO folders VALUES(0, NULL);
      INSERT INTO bookmarks VALUES('private-url', 0, 'user', 3), ('no-folder', NULL, 'user', 0)`)
  }
  const original = readFileSync(source)
  const imported = app('From SQLite', '--from', source)
  for (const language of ['start', ...selected]) {
    const result = imported(language)
    assert.match(result, /bookmarks/)
    assert.doesNotMatch(result, /private-url/)
    assert.match(result, /Sample rows 0/)
    const preview = imported('preview', '--from', source, '--client', language === 'start' ? 'typescript' : language)
    assert.match(preview, /Sample rows 2/)
    assert.match(preview, /Related rows 1/)
    assert.doesNotMatch(preview, /private-url/)
    assert.deepEqual(readFileSync(source), original)
    assert(!readdirSync(join(temp, 'From SQLite')).some(name => name.includes('.sqlite')))
    console.log(language, 'read the imported schema in memory and joined real rows on a temporary copy')
  }
} finally {
  rmSync(temp, { force: true, recursive: true, maxRetries: 4 })
}
