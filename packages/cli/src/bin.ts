#!/usr/bin/env node
// The `mofu` command. It reads mofu.config.ts from the directory it is run
// in (or the file `--config` names); paths in it are from that file.

import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { breaks, manifestOf, type Manifest } from '@mofu-sync/definition'
import { check } from './check.ts'
import { generate, type Config } from './index.ts'

const usage = `mofu generate          write the manifests and each platform's file
mofu generate --check  fail if what is committed is not what would be written
mofu check             run the devices' migrations, and compare the tables with the definitions
mofu breaking --against <commit>
                       say what an app built at that commit of git could not live with now

  --config <file>      the configuration (default: mofu.config.ts)`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: 'boolean', default: false }, config: { type: 'string', default: 'mofu.config.ts' }, against: { type: 'string' } },
})

if (positionals.length !== 1 || !['generate', 'check', 'breaking'].includes(positionals[0]!) || (positionals[0] === 'breaking') !== (values.against !== undefined)) {
  console.error(usage)
  process.exit(2)
}

const file = resolve(values.config)
const config = ((await import(pathToFileURL(file).href)) as { default?: Config }).default
if (!config) throw new Error(`${values.config} has no default export: export default config({ ... })`)

if (positionals[0] === 'check') {
  if (!config.migrations?.length) throw new Error(`${values.config} does not say where the devices' migrations are: \`migrations\``)
  let wrong = 0
  for (const path of config.migrations) {
    const from = resolve(dirname(file), path)
    const names = (await readdir(from)).filter((n) => n.endsWith('.sql')).sort()
    if (names.length === 0) throw new Error(`there is no .sql file in ${path}`)
    const found = check(config.definitions, await Promise.all(names.map(async (name) => ({ name, sql: await readFile(join(from, name), 'utf8') }))))
    for (const what of found) console.error(`${relative(process.cwd(), from)}: ${what}`)
    wrong += found.length
  }
  if (wrong > 0) process.exit(1)
  console.log('The migrations run, and the tables they make are those of the definitions.')
  process.exit()
}

if (positionals[0] === 'breaking') {
  // The manifests are committed, so those of another commit are read from git: no file is changed, and nothing is checked out.
  // What could not be read is no answer, and is told apart from one: it ends with 2, and something an older app could not live with, with 1.
  const stop = (why: string): never => {
    console.error(why)
    process.exit(2)
  }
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
  const found: string[] = []
  for (const path of paths) {
    const older = parse(path, attempt('show', `${values.against}:./${path}`))
    were.add(older.actor)
    const manifest = now.get(older.actor)
    found.push(...(manifest ? breaks(older, manifest) : [`there is no sync actor "${older.actor}" any more`]).map((what) => `${older.actor}: ${what}`))
  }
  for (const actor of now.keys()) if (!were.has(actor)) console.log(`${actor}: new since ${values.against}`)
  if (found.length > 0) {
    console.error(`${found.join('\n')}\n\nAn app built at ${values.against} could not go on with these definitions: until it is updated, the server keeps what it had.\nA new column that may not be null is taken where the server's table gives it a default.`)
    process.exit(1)
  }
  console.log(`An app built at ${values.against} can go on: the server takes it where its manifests are in \`alsoAccept\`.`)
  process.exit()
}

const stale: string[] = []
for (const [path, text] of generate(config)) {
  const to = resolve(dirname(file), path)
  const shown = relative(process.cwd(), to)
  if (values.check) {
    if ((await readFile(to, 'utf8').catch(() => null)) !== text) stale.push(shown)
  } else {
    await mkdir(dirname(to), { recursive: true })
    await writeFile(to, text)
    console.log(`wrote ${shown}`)
  }
}

if (stale.length > 0) {
  console.error(`Not what \`mofu generate\` would write:\n${stale.map((s) => `  ${s}`).join('\n')}\nRun \`mofu generate\` and commit the result.`)
  process.exit(1)
}
if (values.check) console.log('What is committed is what `mofu generate` writes.')
