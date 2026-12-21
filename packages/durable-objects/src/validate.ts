import { validLogical, violation } from '@mofu-sync/definition/schema'
import type { ActorOptions, Value } from './actor.ts'
import type { Project } from './index.ts'
import { Rejected, type Write } from '@mofu-sync/server'
const reject = (reason: string) => new Rejected(reason)

export function migrate(storage: DurableObjectStorage, migrations: Project['migrations']) {
  storage.transactionSync(() => {
    const sql = storage.sql
    sql.exec('CREATE TABLE IF NOT EXISTS mofu_migrations (name TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL)')
    const applied = sql.exec('SELECT name,checksum FROM mofu_migrations ORDER BY name').toArray()
    for (const [i, row] of applied.entries()) {
      const known = migrations[i]
      if (!known || known.name !== row.name || known.checksum !== row.checksum)
        throw new Error('Actor has a newer or different migration at ' + row.name)
    }
    for (const step of migrations.slice(applied.length)) {
      for (const statement of step.statements) sql.exec(statement)
      sql.exec('INSERT INTO mofu_migrations VALUES(?,?)', step.name, step.checksum)
    }
  })
}

export function validators(project: Project): ActorOptions['validators'] {
  const tables = Object.values(project.tables)
  return new Map(tables.flatMap(table => {
    const checks = table.spec.columns.flatMap(field => {
      if (!field.constraints && !field.logical && field.kind !== 'boolean') return []
      return [[field.name, (v: Value) => {
        if (v == null) return
        if (field.kind === 'boolean' && v !== 0 && v !== 1) return reject('Expected a boolean for ' + field.name)
        if (field.logical && !validLogical(field.logical, v)) return reject('Invalid ' + field.logical.type + ' for ' + field.name)
        const bad = violation(table.name, field, v)
        if (bad) return reject(bad.code + ': ' + bad.message)
      }] as const]
    })
    return checks.length ? [[table.name, new Map(checks)] as const] : []
  }))
}

export function guards(project: Project) {
  const checks = new Map<string, (write: Write) => Rejected | undefined>()
  for (const table of project.definition.manifest.tables) {
    const model = project.tables[table.name]
    if (!model) throw new Error('Missing generated table ' + table.name)
    const guarded = table.columns.flatMap((c) => {
      if (!c.format?.startsWith('mofu/') || c.representation === 'payload') return []
      const field = model.spec.columns.find((f) => f.name === c.name)
      const codec = field && model.codec(field)
      if (!codec || typeof codec.validate !== 'function')
        throw new Error('Missing extension validator for ' + table.name + '.' + c.name)
      return [{ codec, column: c.name, operations: c.format.startsWith('mofu/operations/') }]
    })
    if (!guarded.length) continue
    checks.set(table.name, (write) => {
      for (const { codec, column, operations } of guarded) {
        const before = write.before?.[column] ?? null
        const after = write.after?.[column] ?? null
        if (before === after && write.before && write.after) continue
        if ((before !== null && typeof before !== 'string') || (after !== null && typeof after !== 'string'))
          return reject('Expected extension data')
        try {
          if (operations && after !== null) {
            const entries = JSON.parse(after)
            if (
              !entries ||
              typeof entries !== 'object' ||
              Array.isArray(entries) ||
              Object.values(entries).some((v) => typeof v !== 'string')
            )
              return reject('Expected encoded operations')
            if (before !== null && Object.entries(JSON.parse(before)).some(([key, value]) => entries[key] !== value))
              return reject('Operations are immutable')
          }
          codec.validate({
            table: table.name,
            column,
            identity: write.identity,
            installation: write.installation,
            before,
            after,
            change: !write.before ? 'insert' : !write.after ? 'delete' : 'update',
          })
        } catch {
          return reject('Invalid extension write on ' + column)
        }
      }
    })
  }
  return checks
}
