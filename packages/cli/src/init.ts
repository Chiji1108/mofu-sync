import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

export function projectFiles(config: string, targets?: string) {
  const dir = dirname(config)
  const schema = resolve(dir, 'mofu.schema.ts')
  const migrations = resolve(dir, 'migrations')
  if (config === schema) throw new Error('Use a separate config file, such as mofu.config.ts')
  for (const path of [config, schema, resolve(migrations, '0000_baseline')])
    if (existsSync(path))
      throw new Error(`${relative(process.cwd(), path)} exists. Start in a fresh directory to keep your changes.`)
  const available = {
    server: "'./generated/server.ts'",
    typescript: "'./generated/mofu.ts'",
    swift: "'./generated/Mofu.gen.swift'",
    kotlin: "{ file: './generated/Mofu.kt', package: 'app.generated' }",
    rust: "'./generated/mofu.rs'",
  }
  const selected = new Set((targets ?? 'server,typescript').split(',').map((name) => name.trim()))
  for (const name of selected)
    if (!Object.hasOwn(available, name)) throw new Error('Choose --targets from ' + Object.keys(available).join(', '))
  const outputs = Object.entries(available)
    .filter(([name]) => selected.has(name))
    .map(([name, output]) => '    ' + name + ': ' + output + ',')
  const write = (definition: string) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(schema, definition, { flag: 'wx' })
    writeFileSync(
      config,
      `import { project } from '@mofu-sync/cli'
import schema from './mofu.schema.ts'

export default project({
  schema,
  generate: {
${outputs.join('\n')}
  },
})
`,
      { flag: 'wx' },
    )
  }
  return { migrations, write }
}

export function init(config: string, targets?: string, local = false) {
  if (local && targets?.split(',').some(t => t.trim() === 'server'))
    throw new Error('A local project does not need a server target. Add it when you declare an actor.')
  projectFiles(config, targets ?? (local ? 'typescript' : undefined)).write(`import { boolean, integer, schema, table, text } from '@mofu-sync/orm/schema'

export default schema({
  todos: table({
    id: text(),
    title: text().min(1).max(200),
    done: boolean().default(false),
    createdAt: integer(),
  }, { key: 'id', ${local ? '' : "sync: 'list', "}indexes: { todos_by_time: ['createdAt'] } }),
})
`)
}
