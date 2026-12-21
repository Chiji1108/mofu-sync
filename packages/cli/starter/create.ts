// Checkout-only bootstrap while the packages are unpublished. Keep init,
// pull, migration planning and SDK generation on the normal CLI path.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { top } from '../src/names.ts'
import type { SchemaIR } from '@mofu-sync/definition/schema'
import { samples } from './samples.ts'
import { nativeFiles } from './native.ts'

const help = `pnpm starter <new-directory> [--native] [--ui react|vue|svelte|solid] [--from <db>]

Start a local TypeScript project with SQLite. Link this Mofu checkout,
install dependencies with pnpm, and generate the SDK. The default app runs
in Node. --ui starts a browser project. --native also generates Swift,
Kotlin and Rust with runnable projects. --from imports schema only and checks
a temporary copy. Combine --ui and --from to preview a backup in your browser.`
const root = realpathSync(join(import.meta.dirname, '../../..'))
const cli = join(root, 'packages/cli/src/bin.ts')
const web = join(root, 'examples/notes/web')
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const frameworks = {
  react: { dependencies: ['react', 'react-dom'], dev: ['@types/react', '@types/react-dom'] },
  vue: { dependencies: ['vue'], dev: ['@vitejs/plugin-vue', 'vue-tsc'] },
  svelte: { dependencies: ['svelte'], dev: ['@sveltejs/vite-plugin-svelte', 'svelte-check'] },
  solid: { dependencies: ['solid-js', '@solidjs/web'], dev: ['@solidjs/vite-plugin'] },
}
type UI = keyof typeof frameworks

function project(dir: string, ui?: UI, source?: string, native?: boolean) {
  const run = (command: string, ...args: string[]) => {
    const result = spawnSync(command, args, { cwd: dir, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error('Could not complete ' + [basename(command), ...args].join(' '))
  }
  const mofu = (...args: string[]) => run(process.execPath, cli, ...args)
  const files = (folder: string) => cpSync(join(import.meta.dirname, folder), dir, { recursive: true })
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text, { flag: 'wx' })
  const config = (name: string, data: object) => write(name, JSON.stringify(data, null, 2) + '\n')
  // Link just the Mofu packages. Pin the remaining tools to the versions
  // actually exercised with this checkout.
  const link = (name: string) => 'link:' + relative(dir, join(root, 'packages', name)).split(sep).join('/')
  const versions = (packages: string[]) => Object.fromEntries(packages.map(name => {
    const path = join(ui ? web : dirname(dirname(cli)), 'node_modules', name, 'package.json')
    return [name, json(path).version]
  }))
  const check = ui === 'vue' ? 'vue-tsc --noEmit' : ui === 'svelte'
    ? 'svelte-check --tsconfig tsconfig.json --fail-on-warnings' : 'tsc --noEmit'
  config('package.json', {
    name: 'local-app', private: true, type: 'module', packageManager: json(join(root, 'package.json')).packageManager,
    scripts: {
      ...(ui ? { dev: 'vite', build: 'vite build' } : { start: 'node main.ts' }),
      ...(source && { start: 'node main.ts', preview: 'node preview.ts' }),
      ...(native && { swift: 'swift run LocalApp', kotlin: 'gradle --quiet run', rust: 'cargo run --quiet' }),
      generate: 'mofu generate',
      check: 'mofu generate --check && mofu check && ' + check,
    },
    dependencies: {
      '@mofu-sync/orm': link('orm'),
      ...(ui && { '@mofu-sync/browser': link('browser'), ['@mofu-sync/' + ui]: link(ui), ...versions(frameworks[ui].dependencies) }),
    },
    devDependencies: {
      '@mofu-sync/cli': link('cli'),
      '@mofu-sync/testing': link('testing'),
      ...versions(['@types/node', 'typescript', ...(ui ? ['vite', ...frameworks[ui].dev] : [])]),
    },
  })
  config('tsconfig.json', {
    compilerOptions: {
      target: 'es2024', module: ui ? 'esnext' : 'nodenext', moduleResolution: ui ? 'bundler' : 'nodenext',
      strict: true, noEmit: true, noUncheckedIndexedAccess: true, allowImportingTsExtensions: true, skipLibCheck: true,
      types: ['node', ...(ui ? ['vite/client'] : []), ...(ui === 'svelte' ? ['svelte'] : [])],
      ...(ui === 'svelte' && { verbatimModuleSyntax: true }),
      ...(ui === 'react' && { jsx: 'react-jsx' }),
      ...(ui === 'solid' && { jsx: 'preserve', jsxImportSource: '@solidjs/web' }),
    },
    include: ['*.ts', 'generated/*.ts', ...(ui ? ['*.tsx', '*.vue', '*.svelte'] : [])],
  })
  write('.gitignore', 'node_modules/\ndist/\n*.sqlite\n*.sqlite-*\n*.mofu-replica\n.env*\n.dev.vars*\n'
    + (native ? '.build/\n.swiftpm/\n.gradle/\n.kotlin/\nbuild/\ntarget/\n' : ''))
  // Don't install in a parent workspace, even when creating a nested project.
  write('pnpm-workspace.yaml', 'packages: []\n')
  if (ui && source) {
    files('preview/web')
    files('preview/' + ui)
    cpSync(join(import.meta.dirname, ui, 'vite.config.ts'), join(dir, 'vite.config.ts'))
  } else if (ui) {
    files('web')
    files(ui)
  } else if (!source) cpSync(join(import.meta.dirname, 'local.ts'), join(dir, 'main.ts'))
  if (native) {
    if (!source) files('tasks')
    nativeFiles(relative(dir, root).split(sep).join('/')).forEach((text, name) => write(name, text))
  }
  const targets = native ? 'typescript,swift,kotlin,rust' : 'typescript'
  if (source) mofu('pull', '--from', source, '--targets', targets)
  else mofu('init', '--local', '--targets', targets)
  run('pnpm', 'install', '--prefer-offline', '--ignore-scripts', '--no-frozen-lockfile')
  if (source) {
    mofu('check', '--from', source, '--preserve-data')
    mofu('generate')
    cpSync(join(import.meta.dirname, 'preview.ts'), join(dir, 'preview.ts'))
    const schema: SchemaIR = json(join(dir, 'sync/schema.ir.json'))
    if (ui) {
      const file = join(dir, 'query.ts')
      const entries = schema.tables.map(t => '  preview(model.' + top(t.name) + '),')
      writeFileSync(file, readFileSync(file, 'utf8').replace('  // sample', () => entries.join('\n')))
    }
    for (const [path, lines] of Object.entries(samples(schema))) {
      if (path !== 'main.ts' && !native) continue
      const input = path === 'main.ts' ? 'import.ts' : 'imported/' + path
      const template = readFileSync(join(import.meta.dirname, input), 'utf8')
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      write(path, template.replace(/^ *\/\/ sample$/m, () => lines.join('\n')))
    }
  } else mofu('migrate', '--name', 'initial')
  run('pnpm', 'run', 'check')
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ui: { type: 'string' }, from: { type: 'string' }, native: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(help)
  if (positionals.length !== 1 || !positionals[0] || values.from === ''
    || (values.ui !== undefined && !Object.hasOwn(frameworks, values.ui))) throw new Error(help)
  const target = resolve(positionals[0])
  const parent = realpathSync(dirname(target))
  if (existsSync(target)) throw new Error('Choose a new directory. ' + target + ' already exists.')
  if (!existsSync(join(root, 'packages/cli/node_modules/@mofu-sync/definition')))
    throw new Error('Run pnpm install --frozen-lockfile in the Mofu checkout first.')
  const stage = mkdtempSync(join(parent, '.mofu-starter-'))
  try {
    project(stage, values.ui as UI | undefined, values.from && resolve(values.from), values.native)
    if (existsSync(target)) throw new Error('Directory already exists. ' + target)
    renameSync(stage, target)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  console.log('\nReady in ' + positionals[0])
  console.log('cd ' + "'" + positionals[0].replaceAll("'", "'\\''") + "'")
  console.log(values.ui ? 'pnpm dev' : 'pnpm start')
  if (values.native) console.log('Try a native client with pnpm swift, pnpm kotlin or pnpm rust.')
  if (values.from) {
    console.log('The app opens an empty, in-memory database. Your source data was left in place.')
    console.log('To run the typed sample on a temporary copy, use pnpm preview --from <file> inside the app.')
    if (values.ui) console.log('For the browser, prepare a private backup with pnpm exec mofu backup --from <file> --out <copy>.')
  }
}

try { main() } catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
