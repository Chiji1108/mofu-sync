// The packages are checkout links until publication. Only an explicit
// request can change dependencies. Never install from strings in user IR.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { ExtensionIR } from '@mofu-sync/definition/schema'
import { note, ok } from '../src/say.ts'
import { nativeDependency, nativeFiles } from './native.ts'

const fields = { escrow: 'escrow', 'ordered-list': 'orderedList', 'rich-text': 'richText', spatial: 'point' }
const names = Object.keys(fields) as (keyof typeof fields)[]
const root = join(import.meta.dirname, '../../..')
const packageName = (name: string) => '@mofu-sync/' + name
const checkout = (dir: string) => relative(dir, root).split(sep).join('/')
const link = (dir: string, name: string) => 'link:' + checkout(dir) + '/packages/' + name

type Packages = Record<string, string>
type LinkedApp = { dependencies: Packages, devDependencies: Packages, optionalDependencies?: Packages }

function starter(dir: string): LinkedApp | undefined {
  const file = join(dir, 'package.json')
  if (!existsSync(file) || !lstatSync(file).isFile()) return
  const app: LinkedApp = JSON.parse(readFileSync(file, 'utf8'))
  if (app?.dependencies?.[packageName('orm')] === link(dir, 'orm')
    && app.devDependencies?.[packageName('cli')] === link(dir, 'cli')) return app
}

export function missingExtension(error: Error, dir: string) {
  const name = names.find(n => error.message.includes("Cannot find package '" + packageName(n) + "'"))
  if (!name) return error.message
  const hint = starter(dir) ? 'Run `pnpm exec mofu add ' + name + '`.' : 'Add ' + packageName(name) + ' to the schema project.'
  return error.message + '\n' + hint
}

export async function addExtensions(dir: string, requested: string[], preview: boolean) {
  if (!requested.length || requested.some(n => !Object.hasOwn(fields, n)))
    throw new Error('Choose one or more extensions from ' + names.join(', '))
  const app = starter(dir)
  if (!app) throw new Error('Run `mofu add` in an app created with `pnpm starter` from this checkout.')
  const before: ExtensionIR[] = []
  const after: ExtensionIR[] = []
  const additions: string[] = []
  const imports: string[] = []
  for (const name of names) {
    const pkg = packageName(name)
    const current = app.dependencies[pkg]
    if (!current && !requested.includes(name)) continue
    const target = link(dir, name)
    if ((current && current !== target) || app.devDependencies[pkg] || app.optionalDependencies?.[pkg])
      throw new Error('Keep the existing ' + pkg + ' version and configure the native targets manually.')
    // Read the same descriptors used by the SDK generator from this checkout.
    const module = await import(`../../${name}/src/index.ts`)
    const extension: ExtensionIR = module[fields[name]]().spec.extension
    if (extension.typescript !== pkg) throw new Error('Unexpected extension metadata for ' + pkg)
    after.push(extension)
    if (current) before.push(extension)
    if (requested.includes(name)) {
      if (!current || !existsSync(join(dir, 'node_modules', pkg))) additions.push(pkg + '@' + target)
      imports.push(`import { ${fields[name]} } from '${pkg}'`)
    }
  }

  if (additions.length) {
    if (preview) note('Would link ' + additions.map(a => a.split('@link:')[0]).join(', '))
    else execFileSync('pnpm', ['add', '--ignore-scripts', '--prefer-offline', ...additions], { cwd: dir, stdio: 'inherit' })
  }

  // Compare whole files after pnpm returns. Even a hand-edited comment is
  // enough to stop automatic changes to that file and show manual steps.
  const base = checkout(dir)
  const original = nativeFiles(base, before)
  for (const [name, next] of nativeFiles(base, after)) {
    if (name === 'settings.gradle.kts') continue
    const file = join(dir, name)
    if (!existsSync(file)) continue
    const stat = lstatSync(file)
    const current = stat.isFile() && stat.nlink === 1 && readFileSync(file, 'utf8')
    if (current === next) continue
    if (current !== original.get(name)) {
      note(name + ' is customized. Add any missing dependencies by hand.')
      for (const e of after) {
        const deps = nativeDependency(base, e)
        note(deps[name as keyof typeof deps])
      }
    } else if (preview) note('Would update ' + name)
    else {
      writeFileSync(file, next)
      ok('Updated ' + name)
    }
  }
  note('Use these imports in mofu.schema.ts, then run `mofu migrate --name <change>`.')
  for (const line of imports) console.log(line)
}
