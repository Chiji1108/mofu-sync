// pnpm adopt [--native]. All writers get separate copies of one pre-Mofu database.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import type { Store } from '@mofu-sync/orm'
import { sqlite } from '@mofu-sync/orm/node'
import { notes, open } from './generated/mofu.ts'

const server = process.env.MOFU_TEST_SERVER
if (!server || new URL(server).hostname !== '127.0.0.1') throw new Error('Run pnpm adopt to start the local Worker.')
const credentials = { server, identity: 'demo', token: async () => 'local-test', pollInterval: false as const }
const project = import.meta.dirname
const repo = resolve(project, '../..')
const scratch = mkdtempSync(join(tmpdir(), 'mofu-import-'))
const source = join(scratch, 'before.sqlite')
const baseline = join(scratch, 'local.json')
const migrations = readdirSync(join(project, 'migrations'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^\d{4}_/.test(entry.name))
  .map((entry) => entry.name)
  .sort()

function cli(...args: string[]) {
  return execFileSync(process.execPath, [join(repo, 'packages/cli/src/bin.ts'), ...args], { cwd: scratch, encoding: 'utf8' })
}

async function rehearse() {
  const original = new DatabaseSync(source)
  try {
    original.exec(readFileSync(join(project, 'existing.sql'), 'utf8'))
  } finally {
    original.close()
  }
  const before = readFileSync(source)
  symlinkSync(join(project, 'node_modules'), join(scratch, 'node_modules'), 'junction')
  console.log(cli('pull', '--from', source))
  console.log(readFileSync(join(scratch, 'mofu.schema.ts'), 'utf8'))

  cli('generate')
  const local = await import(pathToFileURL(join(scratch, 'generated/mofu.ts')).href)
  writeFileSync(baseline, JSON.stringify(local.schema))

  // Reproduce the edits in this example. New fields have defaults or allow null.
  for (const file of ['mofu.schema.ts', 'mofu.config.ts']) copyFileSync(join(project, file), join(scratch, file))
  cpSync(join(project, 'queries'), join(scratch, 'queries'), { recursive: true })
  const preview = cli('migrate', '--dry-run', '--from', source, '--preserve-data')
  assert.match(preview, /ALTER TABLE "notes" ADD COLUMN "notebook"/)
  assert.match(preview, /actor-notebook.sql/)
  assert.match(preview, /All original rows/)
  assert.deepEqual(readdirSync(join(scratch, 'migrations')), ['0000_baseline'])
  if (migrations.length === 2) {
    cli('migrate', '--name', 'share_notes')
  } else {
    // Developers may already have authored more migrations after this example.
    for (const step of migrations.slice(1))
      cpSync(join(project, 'migrations', step), join(scratch, 'migrations', step), { recursive: true })
    cli('generate')
  }
  console.log(cli('check', '--from', source, '--preserve-data'))
  cli('generate', '--check')
  for (const dir of ['migrations', 'generated', 'sync']) {
    for (const entry of readdirSync(join(scratch, dir), { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const file = join(entry.parentPath, entry.name)
        assert.equal(readFileSync(file, 'utf8'), readFileSync(join(project, relative(scratch, file)), 'utf8'), file)
      }
    }
  }
  assert.deepEqual(readFileSync(source), before)
  return local.open as (file: string) => Promise<Store<object>>
}

async function share(file: string, room: string) {
  const database = sqlite(file)
  try {
    const db = await open({ ...credentials, database })
    try {
      const shared = db.notebook(room)
      assert.equal(await db.from(notes).count(), 2)
      assert.equal(await shared.from(notes).count(), 0)
      await db.sql('UPDATE notes SET notebook = ? WHERE id = ? AND notebook IS NULL', [room, 'chosen'])
      await shared.sync({ signal: AbortSignal.timeout(10_000) })
    } finally {
      db.close()
    }
  } finally {
    await database.close()
  }
}

async function verify(file: string, room: string) {
  const oldApp = new DatabaseSync(file, { readOnly: true })
  try {
    const values = (sql: string) =>
      oldApp
        .prepare(sql)
        .all()
        .map((row) => Object.values(row))
    assert.deepEqual(values('SELECT id, title FROM old_titles ORDER BY id'), [
      ['chosen', 'Coffee ☕'],
      ['kept', 'Private'],
    ])
    assert.deepEqual(values('SELECT id, notebook, views FROM notes ORDER BY id'), [
      ['chosen', room, 0],
      ['kept', null, 0],
    ])
    assert.deepEqual(values('PRAGMA user_version'), [[17]])
    assert.deepEqual(values('PRAGMA application_id'), [[0x4e4f5445]])
    assert.deepEqual(values('PRAGMA integrity_check'), [['ok']])
    assert.deepEqual(values('PRAGMA foreign_key_check'), [])
    assert.deepEqual(
      values('SELECT name FROM mofu_migrations ORDER BY name'),
      migrations.map((name) => [name]),
    )
  } finally {
    oldApp.close()
  }
  const report = JSON.parse(cli('inspect', '--from', file, '--json'))
  assert.deepEqual(report.migrations, migrations)
  assert.equal(report.delivery.pendingWrites, 0)
  assert.equal(report.delivery.failures, 0)
  assert.equal(report.userVersion, 17)
  assert.equal(report.tables.find((t: { name: string }) => t.name === 'notes').rows, 2)
  cli('check', '--from', file)
  const database = sqlite()
  try {
    const peer = await open({ ...credentials, database })
    try {
      await peer.notebook(room).sync({ signal: AbortSignal.timeout(10_000) })
      const rows = await peer.from(notes).all()
      assert.deepEqual(
        rows.map((row) => [row.id, row.title, row.notebook]),
        [['chosen', 'Coffee ☕', room]],
      )
    } finally {
      peer.close()
    }
  } finally {
    await database.close()
  }
}

const writers: [string, ...string[]][] = [['TypeScript']]
if (process.argv.includes('--native'))
  writers.push(
    ['Swift', 'swift', 'test', '--filter', 'notebookWalkthrough'],
    ['Kotlin', 'gradle', '-p', 'native/kotlin', ':test', '--tests', 'dev.mofusync.notes.NotebookTest'],
    ['Rust', 'cargo', 'test', '--manifest-path', 'native/Cargo.toml', '-p', 'mofu-sync', '--test', 'smoke', 'notebook_walkthrough'],
  )
try {
  const local = await rehearse()
  for (const [language, command, ...args] of writers) {
    const file = join(scratch, language + '.sqlite')
    const copy = join(scratch, language + '-backup.sqlite')
    copyFileSync(source, file)
    const run = (path: string, room: string, importing = false) => {
      assert.ok(command)
      execFileSync(command, args, {
        env: { ...process.env, MOFU_ADOPT_DB: path, MOFU_ADOPT_ROOM: room, MOFU_ADOPT_LOCAL: importing ? baseline : undefined },
        cwd: repo,
        stdio: 'inherit',
      })
    }
    if (command) run(file, crypto.randomUUID(), true)
    else {
      await using db = await local(file)
      assert.equal((await db.delivery().get()).writes, 0)
      assert.equal((await db.sql('SELECT title FROM notes')).length, 2)
      await db.sql('UPDATE notes SET title = title')
    }
    const report = JSON.parse(cli('inspect', '--from', file, '--json'))
    assert.equal(report.delivery, null)
    assert.deepEqual(report.migrations, ['0000_baseline'])
    assert.equal(existsSync(file + '.mofu-replica'), false)
    const existing = new DatabaseSync(file, { readOnly: true })
    try {
      assert.equal(existing.prepare("SELECT revision FROM mofu_versions WHERE name='notes'").get()?.revision, 2)
      assert.equal(existing.prepare("SELECT 1 FROM sqlite_schema WHERE name='mofu_outbox'").get(), undefined)
      await backup(existing, copy)
    } finally {
      existing.close()
    }

    // Two backups made before the first shared migration must not inherit
    // the same client id, even if the original file is restored in place.
    const clients = new Set<string>()
    for (const path of [file, copy]) {
      const room = crypto.randomUUID()
      if (command) run(path, room)
      else await share(path, room)
      await verify(path, room)
      const migrated = new DatabaseSync(path, { readOnly: true })
      try {
        const id = migrated.prepare('SELECT client FROM mofu_client').get()?.client
        assert.ok(typeof id === 'string' && id.length)
        clients.add(id)
      } finally {
        migrated.close()
      }
    }
    assert.equal(clients.size, 2)
    console.log(language, 'kept both notes and the old view. Each backup gained its own client id and shared only Coffee ☕.')
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
