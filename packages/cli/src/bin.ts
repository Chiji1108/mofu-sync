#!/usr/bin/env node
// The `mofu` command. It reads mofu.config.ts from the directory it is run
// in (or the file `--config` names); paths in it are from that file.

import { execFileSync, spawn } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { breaks, manifestOf, type Manifest } from '@mofu-sync/definition'
import { check } from './check.ts'
import { generate, type Config } from './index.ts'
import { note, ok, stop, verdict, wrong } from './say.ts'

const usage = `mofu generate          write the manifests and each platform's file
mofu generate --check  fail if what is committed is not what would be written
mofu generate --watch  write them again whenever the configuration, or a file it imports, changes
mofu check             run the devices' migrations, and compare the tables with the definitions
mofu breaking --against <commit>
                       say what an app built at that commit of git could not live with now

  --config <file>      the configuration (default: mofu.config.ts)`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: 'boolean', default: false }, watch: { type: 'boolean', default: false }, config: { type: 'string', default: 'mofu.config.ts' }, against: { type: 'string' } },
})

if (positionals.length !== 1 || !['generate', 'check', 'breaking'].includes(positionals[0]!) || (positionals[0] === 'breaking') !== (values.against !== undefined) || (values.watch && (positionals[0] !== 'generate' || values.check))) {
  console.error(usage)
  process.exit(2)
}

const file = resolve(values.config)

// Watching is Node's own: it runs this command again, without `--watch`, whenever a file that run imported has changed. Those are
// the configuration and the definitions with all they import, which is what the files written are made from.
if (values.watch) {
  const again = spawn(process.execPath, ['--watch', '--watch-preserve-output', fileURLToPath(import.meta.url), 'generate', '--config', file], { stdio: 'inherit' })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => again.kill(signal))
  process.exit(await new Promise<number>((done) => again.on('exit', (code) => done(code ?? 0))))
}
const config = ((await import(pathToFileURL(file).href).catch((error: Error) => stop(`${values.config}: ${error.message}`))) as { default?: Config }).default ?? stop(`${values.config} has no default export: export default config({ ... })`)
const shown = (path: string) => relative(process.cwd(), path) || '.'

if (positionals[0] === 'check') {
  if (!config.migrations?.length) stop(`${values.config} does not say where the devices' migrations are: \`migrations\``)
  let failed = false
  for (const path of config.migrations!) {
    const from = resolve(dirname(file), path)
    const names = (await readdir(from).catch(() => stop(`there is no directory ${shown(from)}`))).filter((n) => n.endsWith('.sql')).sort()
    if (names.length === 0) stop(`there is no .sql file in ${shown(from)}`)
    const found = check(config.definitions, await Promise.all(names.map(async (name) => ({ name, sql: await readFile(join(from, name), 'utf8') }))))
    if (found.length > 0) wrong(shown(from), found)
    else ok(`${shown(from)}: ${names.length} ${names.length === 1 ? 'migration' : 'migrations'}`)
    failed ||= found.length > 0
  }
  verdict(failed, failed ? 'The tables the migrations make are not those of the definitions.' : 'The migrations run, and the tables they make are those of the definitions.')
  process.exit(failed ? 1 : 0)
}

if (positionals[0] === 'breaking') {
  // The manifests are committed, so those of another commit are read from git: no file is changed, and nothing is checked out.
  // What could not be read is no answer, and is told apart from one: it ends with 2, and something an older app could not live with, with 1.
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dirname(file), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const attempt = (...args: string[]) => {
    try {
      return git(...args)
    } catch (error) {
      return stop(`git ${args.join(' ')}: ${((error as { stderr?: string }).stderr || (error as Error).message).trim()}`)
    }
  }
  try {
    git('rev-parse', '--verify', '--quiet', `${values.against}^{commit}`)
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
  const folder = `./${config.manifests.replace(/\/+$/, '')}/`
  const paths = attempt('ls-tree', '--name-only', values.against!, folder).split('\n').filter((path) => path.endsWith('.json'))
  if (paths.length === 0) stop(`there is no manifest in ${config.manifests} at ${values.against}: nothing is compared`)
  const now = new Map(config.definitions.map((d) => [d.manifest.actor, d.manifest]))
  const were = new Set<string>()
  let failed = false
  for (const path of paths) {
    const older = parse(path, attempt('show', `${values.against}:./${path}`))
    were.add(older.actor)
    const manifest = now.get(older.actor)
    const found = manifest ? breaks(older, manifest) : ['there is no such sync actor any more']
    if (found.length > 0) wrong(older.actor, found)
    else ok(older.actor)
    failed ||= found.length > 0
  }
  for (const actor of now.keys()) if (!were.has(actor)) note(`${actor}: new since ${values.against}`)
  if (failed) verdict(true, `An app built at ${values.against} could not go on with these definitions.`, "Until it is updated, the server keeps what it had. A new column that may not be null is taken where the server's table gives it a default.")
  else verdict(false, `An app built at ${values.against} can go on.`, 'The server takes it where its manifests are in `alsoAccept`.')
  process.exit(failed ? 1 : 0)
}

const stale: string[] = []
for (const [path, text] of generate(config)) {
  const to = resolve(dirname(file), path)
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

if (values.check) {
  for (const path of stale) wrong(path)
  verdict(stale.length > 0, stale.length > 0 ? 'What is committed is not what `mofu generate` would write.' : 'What is committed is what `mofu generate` writes.', stale.length > 0 ? 'Run `mofu generate` and commit the result.' : '')
  process.exit(stale.length > 0 ? 1 : 0)
}
