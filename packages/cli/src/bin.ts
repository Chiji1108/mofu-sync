#!/usr/bin/env node
// The `mofu` command. It reads mofu.config.ts from the directory it is run
// in (or the file `--config` names); paths in it are from that file.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { check } from './check.ts'
import { generate, type Config } from './index.ts'

const usage = `mofu generate          write the manifests and each platform's file
mofu generate --check  fail if what is committed is not what would be written
mofu check             run the devices' migrations, and compare the tables with the definitions

  --config <file>      the configuration (default: mofu.config.ts)`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: 'boolean', default: false }, config: { type: 'string', default: 'mofu.config.ts' } },
})

if (positionals.length !== 1 || !['generate', 'check'].includes(positionals[0]!)) {
  console.error(positionals[0] === 'breaking' ? `mofu breaking is not built yet.\n\n${usage}` : usage)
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
