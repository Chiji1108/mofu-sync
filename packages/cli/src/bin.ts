#!/usr/bin/env node
// The `mofu` command. It reads mofu.config.ts from the directory it is run
// in (or the file `--config` names); paths in it are from that file.

import { execFileSync, spawn } from 'node:child_process'
import { watch } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { breaks, manifestOf, type Manifest } from '@mofu-sync/definition'
import { definitions } from '@mofu-sync/definition/schema'
import { checkedHistory, planMigration, saveMigration, type History } from './migrations.ts'
import { parseRenames } from './rename.ts'
import { init } from './init.ts'
import { worker } from '../starter/worker.ts'
import { addExtensions, missingExtension } from '../starter/extensions.ts'
import { saveBackup } from './backup.ts'
import { inspect, describe } from './inspect.ts'
import { pull } from './pull.ts'
import { preview } from './preview.ts'
import { queries } from './sql.ts'
import { sdkFiles } from './project.ts'
import type { Project } from './index.ts'
import { note, ok, stop, verdict, wrong } from './say.ts'

const usage = `mofu init [--local]    start a schema and project configuration, optionally without sync
mofu add <extensions...> [--dry-run]
                       link optional types in a starter (escrow, ordered-list, rich-text, spatial)
mofu inspect --from <db> [--json]
                       show local tables, migrations and delivery counts, without loading a project
mofu backup --from <db> --out <copy>
                       save a standalone SQLite copy including committed WAL pages
mofu pull --from <db>  read SQLite and write an editable schema and a baseline
mofu migrate --name <change> [--device-sql <file>]
                       write a migration for the device and each actor and generate SDKs
mofu migrate --dry-run print proposed SQL and validate all targets without writing any files
  --rename <old=new>   rename a local table or a column (table.old=new), repeat for each rename
  --from <db> [--preserve-data]
                       test the proposed migration on a private copy before writing it
mofu worker --name <worker> [--dry-run]
                       create an editable private Cloudflare Worker for the generated server
mofu generate          write the manifests and each platform's file
mofu generate --check  fail if generated files are stale
mofu generate --watch  regenerate when the configuration, imports or SQL files change
mofu check [--from <db> [--preserve-data]]
                       verify migrations, optionally on a private copy of an existing SQLite file
                       --preserve-data requires every original row and value to survive
mofu breaking --against <commit>
                       say what an app built at that commit of git could not live with now

  --targets <list>     choose outputs for init or pull (server,typescript,swift,kotlin,rust)
  --config <file>      the configuration (default: mofu.config.ts)`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    targets: { type: 'string' },
    local: { type: 'boolean', default: false },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    'device-sql': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    rename: { type: 'string', multiple: true },
    from: { type: 'string' },
    out: { type: 'string' },
    'preserve-data': { type: 'boolean' },
    name: { type: 'string' },
    check: { type: 'boolean', default: false },
    watch: { type: 'boolean', default: false },
    config: { type: 'string', default: 'mofu.config.ts' },
    against: { type: 'string' },
  },
})

if (values.help) {
  console.log(usage)
  process.exit(0)
}
if (
  (positionals.length !== 1 && positionals[0] !== 'add') ||
  (positionals[0] === 'add' && values.config !== 'mofu.config.ts') ||
  (values.local && positionals[0] !== 'init') ||
  ((values['device-sql'] !== undefined || values.rename) && positionals[0] !== 'migrate') ||
  (values.name !== undefined && !['migrate', 'worker'].includes(positionals[0]!)) ||
  (positionals[0] === 'worker' && !values.name) ||
  (values['dry-run'] && !['migrate', 'add', 'worker'].includes(positionals[0]!)) ||
  (values.targets !== undefined && !['pull', 'init'].includes(positionals[0]!)) ||
  (values.json && positionals[0] !== 'inspect') ||
  !['init', 'add', 'backup', 'worker', 'pull', 'inspect', 'migrate', 'generate', 'check', 'breaking'].includes(positionals[0]!) ||
  (positionals[0] === 'breaking') !== (values.against !== undefined) ||
  (positionals[0] === 'backup' ? !values.out : values.out !== undefined) ||
  (['pull', 'inspect', 'backup'].includes(positionals[0]!) && !values.from) ||
  (values.from !== undefined && (!values.from || !['pull', 'inspect', 'backup', 'check', 'migrate'].includes(positionals[0]!))) ||
  (values['preserve-data'] && (!['migrate', 'check'].includes(positionals[0]!) || !values.from)) ||
  (positionals[0] === 'migrate' && !values.name && !values['dry-run']) ||
  (values.check && positionals[0] !== 'generate') ||
  (values.watch && (positionals[0] !== 'generate' || values.check))
) {
  console.error(usage)
  process.exit(2)
}

const file = resolve(values.config)
const dir = dirname(file)
function attempt<T>(run: () => T): T {
  try {
    return run()
  } catch (e) {
    return stop((e as Error).message)
  }
}
if (positionals[0] === 'add') {
  await addExtensions(dir, positionals.slice(1), values['dry-run']).catch((e: Error) => stop(e.message))
  process.exit(0)
}
if (positionals[0] === 'backup') {
  await saveBackup(resolve(values.from!), resolve(values.out!)).catch((e: Error) => stop(e.message))
  ok('Created a standalone SQLite backup at ' + values.out)
  note('Keep it private. A backup can contain credentials, local drafts and a device identity.')
  process.exit(0)
}
if (positionals[0] === 'inspect') {
  const report = attempt(() => inspect(resolve(values.from!)))
  const output = values.json ? JSON.stringify(report) : describe(report)
  await new Promise<void>((done, fail) => process.stdout.write(output + '\n', e => e ? fail(e) : done()))
  process.exit(0)
}
if (positionals[0] === 'init') {
  attempt(() => init(file, values.targets, values.local))
  ok('Wrote mofu.schema.ts and ' + values.config)
  note('Edit the schema, then run `mofu migrate --name initial` to generate the SQL and SDKs.')
  process.exit(0)
}
if (positionals[0] === 'pull') {
  const result = attempt(() => pull(resolve(values.from!), file, values.targets))
  ok(
    `Read ${result.tables} tables and wrote mofu.schema.ts, ${values.config} and migrations/0000_baseline. The source database is unchanged.`,
  )
  for (const warning of result.warnings) note(warning)
  note(
    'Review the schema. Run `mofu generate` to use it locally. Add sync to individual tables, then run `mofu migrate --name add_sync`.',
  )
  process.exit(0)
}

// Watching is Node's own: it runs this command again, without `--watch`, whenever a file that run imported has changed. Those are
// the configuration and the definitions with all they import, which is what the files written are made from.
if (values.watch) {
  const again = spawn(
    process.execPath,
    ['--watch', '--watch-preserve-output', fileURLToPath(import.meta.url), 'generate', '--config', file],
    { stdio: 'inherit', env: { ...process.env, MOFU_WATCH_QUERIES: '1' } },
  )
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => again.kill(signal))
  process.exit(await new Promise<number>((done) => again.on('exit', (code) => done(code ?? 0))))
}
const app = (
  (await import(pathToFileURL(file).href).catch((error: Error) => stop(`${values.config}: ${missingExtension(error, dir)}`))) as {
    default?: Project
  }
).default
if (!app?.schema || !app.generate) stop(`${values.config} must export default project({ schema, generate: { … } })`)
if (positionals[0] === 'worker') {
  attempt(() => worker(dir, app, values.name!, values['dry-run']))
  process.exit(0)
}
const config = { definitions: attempt(() => definitions(app.schema)), manifests: app.manifests ?? 'sync' }
async function inspectDatabase(history: History) {
  if (!values.from) return
  const preserveData = values['preserve-data']
  const result = await preview(resolve(values.from), history, { preserveData }).catch((e: Error) => stop(e.message))
  for (const { name, original, from, to } of result.tables) {
    const label = original ? `"${original}" → "${name}"` : `"${name}"`
    note(`${label} rows before ${from}, after ${to}`)
  }
  if (preserveData) ok('All original rows, column values and storage classes were preserved.')
  ok(
    `Verified ${result.applied.length} pending migrations on a temporary copy. Integrity and foreign keys passed. user_version remains ${result.userVersion}.`,
  )
  note('The source is unchanged. Review data transformations and test the generated SDK before rollout.')
}

const migrations = resolve(dir, app.migrations ?? 'migrations')
let outputs: Map<string, string> | undefined
if (positionals[0] === 'migrate') {
  const deviceSQL =
    values['device-sql'] !== undefined ? await readFile(values['device-sql'], 'utf8').catch((e) => stop(e.message)) : undefined
  const plan = attempt(() => planMigration(migrations, app.schema, values.name ?? 'preview', {
    deviceSQL, renames: parseRenames(values.rename ?? []),
  }))
  const pending = plan?.history ?? attempt(() => checkedHistory(migrations, app.schema))
  if (!plan) ok('Schema unchanged')
  if (plan && values['dry-run']) {
    for (const [file, text] of plan.files) {
      if (file.endsWith('.sql')) console.log('-- ' + plan.name + '/' + file + '\n' + (text.trim() || '-- No SQL changes') + '\n')
    }
  }
  // A stale SQL query or a failed preservation check must leave no half step.
  outputs = attempt(() => sdkFiles(app, dir, pending))
  await inspectDatabase(pending)
  if (values['dry-run']) {
    ok('Dry run complete. No migration or SDK files were written.')
    process.exit(0)
  }
  if (plan) ok('Wrote ' + attempt(() => saveMigration(migrations, plan)) + '. Review the SQL before deploying.')
}
if (positionals[0] === 'check') {
  const h = attempt(() => checkedHistory(migrations, app.schema))
  const plans = attempt(() => queries(dir, app.queries, h))
  if (plans.length) ok('Checked ' + plans.length + ' SQL statements against the migrated schema')
  const actors = Object.keys(h.actors).length
  ok(
    `Verified ${h.device.length} device migration${h.device.length === 1 ? '' : 's'} and schemas for ${actors} actor${actors === 1 ? '' : 's'}`,
  )
  await inspectDatabase(h)
  process.exit(0)
}
const shown = (path: string) => relative(process.cwd(), path) || '.'

if (positionals[0] === 'breaking') {
  // The manifests are committed, so those of another commit are read from git: no file is changed, and nothing is checked out.
  // What could not be read is no answer, and is told apart from one: it ends with 2, and something an older app could not live with, with 1.
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dirname(file), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const attempt = (...args: string[]) => {
    try {
      return git(...args)
    } catch (error) {
      return stop(`git ${args.join(' ')}: ${((error as { stderr?: string }).stderr || (error as Error).message).trim()}`)
    }
  }
  let commit: string
  try {
    commit = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${values.against}^{commit}`).trim()
  } catch {
    stop(`git knows no commit "${values.against}"`)
  }
  const parse = (path: string, text: string): Manifest => {
    try {
      return manifestOf(JSON.parse(text))
    } catch (error) {
      return stop(`${path} at ${values.against}: ${(error as Error).message}`)
    }
  }
  // Every manifest that was there is compared, and not only those of the sync actors there are now: one that is gone was some app's.
  const folder = './' + relative(dir, resolve(dir, config.manifests)) + '/'
  const paths = attempt('ls-tree', '--name-only', commit, '--', folder)
    .split('\n')
    .filter((path) => path.endsWith('.json') && !path.endsWith('.ir.json') && basename(path) !== 'dependencies.json')
  if (paths.length === 0) stop(`there is no manifest in ${config.manifests} at ${values.against}: nothing is compared`)
  const now = new Map(config.definitions.map((d) => [d.manifest.actor, d.manifest]))
  const were = new Set<string>()
  let failed = false
  for (const path of paths) {
    const older = parse(path, attempt('show', `${commit}:./${path}`))
    were.add(older.actor)
    const manifest = now.get(older.actor)
    const found = manifest ? breaks(older, manifest) : ['there is no such sync actor any more']
    if (found.length > 0) wrong(older.actor, found)
    else ok(older.actor)
    failed ||= found.length > 0
  }
  for (const actor of now.keys()) if (!were.has(actor)) note(`${actor}: new since ${values.against}`)
  if (failed)
    verdict(
      true,
      `An app built at ${values.against} could not go on with these definitions.`,
      "Until it is updated, the server keeps what it had. A new column that may not be null is taken where the server's table gives it a default.",
    )
  else
    verdict(false, `An app built at ${values.against} can go on.`, 'The server takes it where its manifests are in `alsoAccept`.')
  process.exit(failed ? 1 : 0)
}

async function generate(project: Project, files = sdkFiles(project, dir)) {
  const stale: string[] = []

  for (const [path, text] of files) {
    if (path.endsWith('/dependencies.json') && !values.check) {
      for (const [target, items] of Object.entries(JSON.parse(text))) {
        if (!Array.isArray(items)) continue
        if (target in project.generate || (target === 'typescript' && project.generate.server))
          note(target + ' dependencies — ' + items.join(', '))
      }
    }
    const to = resolve(dir, path)
    if (values.check) {
      if ((await readFile(to, 'utf8').catch(() => null)) !== text) stale.push(shown(to))
      else ok(shown(to))
    } else if ((await readFile(to, 'utf8').catch(() => null)) === text) {
      // Left as it is: a file written again with what it holds would wake whatever watches it, this command among them.
      ok(shown(to))
    } else {
      await mkdir(dirname(to), { recursive: true })
      await writeFile(to, text)
      ok(`wrote ${shown(to)}`)
    }
  }

  // Only remove generated sidecars with the expected ownership marker.
  // Failed compilation never reaches this step.
  const emitted = new Set([...files.keys()].map(path => resolve(dir, path)))
  for (const name of ['queries.ir.json', 'dependencies.json']) {
    const path = resolve(dir, config.manifests, name)
    if (emitted.has(path)) continue
    const previous = await readFile(path, 'utf8').then(text => JSON.parse(text)).catch(() => null)
    if (previous?.generator !== 'mofu' || previous.version !== 1) continue
    const sections = name === 'queries.ir.json' ? ['queries'] : ['typescript', 'swift', 'kotlin', 'rust']
    if (!sections.every(key => Array.isArray(previous[key]))) continue
    if (values.check) stale.push(shown(path))
    else {
      await rm(path)
      ok('removed ' + shown(path))
    }
  }

  if (values.check) {
    for (const path of stale) wrong(path)
    verdict(
      stale.length > 0,
      stale.length > 0
        ? 'Generated files are out of date.'
        : 'Generated files are up to date.',
      stale.length > 0 ? 'Run `mofu generate` to update the files listed above.' : '',
    )
    process.exit(stale.length > 0 ? 1 : 0)
  }
}

// Node watches all imported modules. Raw .sql files are read by the
// generator, so observe their directory as well (including adds/deletes).
// Serializing runs keeps an older, slower write from winning a race.
if (process.env.MOFU_WATCH_QUERIES === '1' && app.queries && positionals[0] === 'generate') {
  const folder = resolve(dir, app.queries)
  let pending = Promise.resolve()
  let timer: NodeJS.Timeout | undefined
  const run = () => {
    pending = pending.then(() => generate(app)).catch(error => { wrong((error as Error).message) })
  }
  const watcher = attempt(() => watch(folder, (_event, name) => {
    if (name && !name.endsWith('.sql')) return
    clearTimeout(timer)
    timer = setTimeout(run, 80)
  }))
  watcher.on('error', error => stop(error.message))
  run()
} else {
  await generate(app, outputs).catch((error: Error) => stop(error.message))
}
