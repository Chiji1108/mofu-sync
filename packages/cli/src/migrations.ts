import { searchChanges, verifySearch } from './search.ts'
import { renamePlan, type Rename } from './rename.ts'
import { columnChecks, constrain, verifyChecks } from './constraints.ts'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual as equal } from 'node:util'
import {
  definitions,
  extensionFormat,
  logicalFormat,
  storage,
  validateSchema,
  type ColumnIR,
  type Migration,
  type SchemaIR,
  type TableIR,
} from '@mofu-sync/definition/schema'

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
export function logicalCheck(c: ColumnIR) {
  if (!c.logical) return '1'
  const name = quote(c.name)
  const check = (() => {
    switch (c.logical.type) {
      case 'date':
        return `length(${name})=10 AND substr(${name},1,4)>='0001' AND date(${name},'+0 days') IS ${name}`
      case 'time':
        return `${name} GLOB '[0-2][0-9]:[0-5][0-9]:[0-5][0-9]' AND ${name}<'24'`
      case 'instant':
        return `typeof(${name})='integer' AND ${name} BETWEEN -62135596800000 AND 253402300799999`
      case 'enum':
        return name + ' IN (' + c.logical.values.map((s) => "'" + s.replaceAll("'", "''") + "'").join(', ') + ')'
      case 'id':
      case 'ref':
        return `length(${name})>0`
    }
  })()
  const text = c.kind === 'text' ? `typeof(${name})='text' AND instr(${name},char(0))=0 AND ` : ''
  return text + check
}

function field(table: string, c: ColumnIR): string {
  const sql = [quote(c.name), storage(c).toUpperCase()]
  if (!c.nullable) sql.push('NOT NULL')
  const v = c.default
  if (v !== undefined) sql.push('DEFAULT', typeof v === 'string' ? "'" + v.replaceAll("'", "''") + "'" : String(+v))
  if (c.logical) sql.push(`CHECK (${quote(c.name)} IS NULL OR (${logicalCheck(c)}))`)
  sql.push(...columnChecks(table, c))
  return sql.join(' ')
}
const list = (keys: string[]) => '(' + keys.map(quote).join(', ') + ')'
const column = (c: ColumnIR) => [
  storage(c),
  c.nullable,
  typeof c.default === 'boolean' ? +c.default : c.default,
  c.extension && extensionFormat(c.extension),
  c.logical && logicalFormat(c.logical),
]
const indexes = (ir: SchemaIR) =>
  new Map(ir.tables.flatMap((t) => t.indexes.map((i) => [i.name, { table: t.name, columns: i.columns }] as const)))

// SQLite uses an expression index when the corresponding SDK predicate
// spells the JSON expression the same way. No optional R*Tree build needed.
function tupleIndexes(ir: SchemaIR) {
  const result = new Map<string, string>()
  for (const t of ir.tables)
    for (const c of t.columns)
      if (c.extension?.tupleIndex) {
        const name = '_mofu_tuple_' + t.name.length + '_' + t.name + '_' + c.name
        const columns = c.extension.tupleIndex.map((i) => `json_extract(${quote(c.name)}, '$[${i}]')`)
        result.set(name, `CREATE INDEX ${quote(name)} ON ${quote(t.name)} (${columns.join(', ')})`)
      }
  return result
}

/** Neither a table rebuild nor a destructive rename is inferred from a
 * missing name. A migration that could lose rows needs an explicit plan. */
export function difference(original: SchemaIR, after: SchemaIR, renames: Rename[] = []): string[] {
  const { previous: before, statements } = renamePlan(original, after, renames)
  const search = searchChanges(original, after)
  statements.unshift(...search.drop)
  const refuse = (object: string) => {
    throw new Error(
      `Cannot safely migrate ${object}. For a local rename use --rename old=new or --rename table.old=new. Otherwise add a new nullable column or table, migrate its values explicitly and keep the original until verified. For a device rebuild you can supply reviewed SQL with --device-sql <file>.`,
    )
  }
  const previous = indexes(before)
  const changed = indexes(after)
  for (const [name, v] of previous) if (!equal(v, changed.get(name))) statements.push('DROP INDEX ' + quote(name))
  for (const from of before.tables) {
    const to = after.tables.find((t) => t.name === from.name)
    if (!to || !equal(from.key, to.key)) refuse(quote(from.name) + ' or its primary key')
    for (const c of from.columns) {
      const next = to!.columns.find((i) => i.name === c.name)
      if (!next || !equal(column(c), column(next))) refuse(quote(from.name) + '.' + quote(c.name))
      statements.push(...constrain(from.name, c, next!))
    }
  }
  for (const to of after.tables) {
    const from = before.tables.find((t) => t.name === to.name)
    if (!from) {
      const fields = to.columns.map(c => field(to.name, c))
      if (to.key.length) fields.push('PRIMARY KEY ' + list(to.key))
      statements.push(`CREATE TABLE ${quote(to.name)} (\n  ${fields.join(',\n  ')}\n)`)
    } else
      for (const c of to.columns) {
        if (from.columns.some((old) => old.name === c.name)) continue
        if (!c.nullable && c.default === undefined) refuse(quote(to.name) + '.' + quote(c.name) + ' without a default')
        statements.push('ALTER TABLE ' + quote(to.name) + ' ADD COLUMN ' + field(to.name, c))
      }
  }
  for (const [name, v] of changed)
    if (!equal(v, previous.get(name))) {
      statements.push(`CREATE INDEX ${quote(name)} ON ${quote(v.table)} ${list(v.columns)}`)
    }
  const old = tupleIndexes(original),
    next = tupleIndexes(after)
  for (const [name, v] of old) if (next.get(name) !== v) statements.push('DROP INDEX ' + quote(name))
  for (const [name, v] of next) if (old.get(name) !== v) statements.push(v)
  statements.push(...search.create)
  return statements
}

/** A Durable Object has its own database. Device-only columns and any
 * indexes which include them have no counterpart there. */
export function actorSchema(ir: SchemaIR, actor: string): SchemaIR {
  const tables: TableIR[] = ir.tables
    .filter((t) => t.sync?.actor === actor)
    .map((t) => {
      const columns = t.columns.filter((c) => c.name !== actor && !c.local)
      return {
        name: t.name,
        columns,
        key: t.key.filter((c) => c !== actor),
        indexes: t.indexes.filter((i) => i.columns.every((k) => columns.some((c) => c.name === k))),
      }
    })
  return { version: 1, tables }
}

type Snapshot = { schema: SchemaIR; baseline?: Migration['baseline']; renames?: Rename[] }
export type History = {
  schema: SchemaIR
  device: Migration[]
  actors: Record<string, Migration[]>
  renames: Record<string, Rename[]>
}
const start = (): SchemaIR => ({ version: 1, tables: [] })
const delimiter = '\n-- mofu:next\n'
const sql = (statements: string[]) => statements.map((s) => s + ';').join(delimiter) + '\n'
const json = (x: unknown) => JSON.stringify(x, null, 2) + '\n'
const actorNames = (ir: SchemaIR) => definitions(ir).map((d) => d.manifest.actor)

// A preview, a newly written step and a subsequent CLI run must see the
// same SQL boundaries, checksums and rename history.
function append(result: History, name: string, read: (file: string) => string) {
  const snapshot: Snapshot = JSON.parse(read('schema.json'))
  validateSchema(snapshot.schema)
  const renames = snapshot.renames
  if (renames) {
    renamePlan(result.schema, snapshot.schema, renames)
    result.renames[name] = renames
  }
  const migration = (file: string, baseline?: Migration['baseline']): Migration => {
    const text = read(file)
    const hash = createHash('sha256').update(JSON.stringify(snapshot.schema))
    if (renames && file === 'device.sql') hash.update(JSON.stringify(renames))
    const checksum = hash.update(text).digest('hex')
    return { name, checksum, statements: text.trim() ? text.trim().split(delimiter) : [], ...(baseline && { baseline }) }
  }
  result.device.push(migration('device.sql', snapshot.baseline))
  for (const actor of actorNames(snapshot.schema)) (result.actors[actor] ??= []).push(migration('actor-' + actor + '.sql'))
  result.schema = snapshot.schema
}

export function history(dir: string): History {
  const result: History = { schema: start(), device: [], actors: Object.create(null), renames: Object.create(null) }
  if (!existsSync(dir)) return result
  const names = readdirSync(dir).filter((name) => /^\d+_/.test(name)).sort()
  for (const [n, name] of names.entries()) {
    if (!name.startsWith(String(n).padStart(4, '0') + '_')) throw new Error('Unexpected migration order at ' + name)
    append(result, name, file => readFileSync(join(dir, name, file), 'utf8'))
  }
  return result
}

export type MigrationPlan = { name: string; files: Map<string, string>; history: History }

type Options = { baseline?: Migration['baseline']; deviceSQL?: string; renames?: Rename[] }

export function planMigration(
  dir: string,
  schema: SchemaIR,
  label: string,
  { baseline, deviceSQL, renames = [] }: Options = {},
): MigrationPlan | undefined {
  if (!/^[a-zA-Z0-9_-]+$/.test(label)) throw new Error('Use letters, digits, underscores or hyphens in the migration name')
  validateSchema(schema)
  const last = history(dir)
  if (deviceSQL !== undefined) {
    if (!deviceSQL.trim() || baseline) throw new Error('Supply nonempty device SQL after the baseline')
    if (renames.length) throw new Error('Use --rename separately from --device-sql')
    deviceSQL = deviceSQL.replaceAll('\r\n', '\n').trim() + '\n'
  }
  if (last.device.length && equal(schema, last.schema) && !deviceSQL && !renames.length) return
  if (baseline && (last.device.length || renames.length)) throw new Error('Import a baseline into an empty migrations folder')
  const files = new Map([
    ['schema.json', json({ schema, ...(baseline && { baseline }), ...(renames.length && { renames }) })],
    ['device.sql', baseline ? sql(baseline.map((b) => b.sql)) : (deviceSQL ?? sql(difference(last.schema, schema, renames)))],
  ])
  for (const actor of actorNames(last.schema))
    if (!actorNames(schema).includes(actor)) throw new Error(`Cannot silently remove actor "${actor}"`)
  for (const actor of actorNames(schema)) {
    const from = actorSchema(last.schema, actor)
    const to = actorSchema(schema, actor)
    files.set('actor-' + actor + '.sql', sql(difference(from, to)))
  }
  const name = String(last.device.length).padStart(4, '0') + '_' + label
  append(last, name, file => files.get(file)!)
  verify(schema, last.device)
  for (const actor of actorNames(schema)) verify(actorSchema(schema, actor), last.actors[actor]!)
  return { name, files, history: last }
}

export function saveMigration(dir: string, { name, files }: MigrationPlan) {
  const path = resolve(dir, name)
  mkdirSync(dir, { recursive: true })
  const staging = mkdtempSync(join(dir, '.mofu-'))
  try {
    for (const [file, content] of files) writeFileSync(join(staging, file), content, { flag: 'wx' })
    if (existsSync(path)) throw new Error('Migration already exists at ' + path)
    renameSync(staging, path)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return name
}

export function writeMigration(
  dir: string,
  schema: SchemaIR,
  label: string,
  baseline?: Migration['baseline'],
  deviceSQL?: string,
): string | undefined {
  const plan = planMigration(dir, schema, label, { baseline, deviceSQL })
  return plan && saveMigration(dir, plan)
}

/** Prove the committed migrations make the current physical projection
 * before embedding them in an SDK. Import baselines may contain additional
 * triggers, constraints and indexes that should be left intact. */
export function verify(schema: SchemaIR, steps: Migration[]) {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: false })
  try {
    verifyDatabase(db, schema, steps)
  } finally {
    db.close()
  }
}

export function verifyDatabase(db: DatabaseSync, schema: SchemaIR, steps: Migration[]) {
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; BEGIN')
  for (const step of steps)
    for (const text of step.statements) {
      const command = text.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, '')
      if (!/^(?:create|alter|drop|insert|update|delete|replace|with)\b/i.test(command))
        throw new Error(step.name + ': use one DDL or data change per statement. Mofu manages the transaction.')
      const stmt = db.prepare(text)
      if (stmt.sourceSQL.trim() !== text.trim())
        throw new Error(`${step.name}: separate SQL statements with -- mofu:next on its own line`)
      stmt.run()
    }
  db.exec('COMMIT')
  for (const [name, sql] of tupleIndexes(schema)) {
    if (db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name)?.sql !== sql)
      throw new Error('Migrations do not create expression index ' + name)
  }
  for (const t of schema.tables) {
    verifySearch(db, t)
    const fields = db.prepare('SELECT * FROM pragma_table_info(?) ORDER BY pk').all(t.name)
    if (
      !equal(
        t.key,
        fields.filter((c) => c.pk).map((c) => c.name),
      )
    )
      throw new Error(`Migrations do not create the key of "${t.name}"`)
    for (const col of t.columns) {
      const found = fields.find((c) => c.name === col.name)
      verifyChecks(db, t.name, col)
      if (!found) throw new Error(`Migrations do not create "${t.name}"."${col.name}"`)
      const declared = String(found.type).toUpperCase()
      const rowID =
        t.key.length === 1 &&
        found.pk === 1 &&
        declared === 'INTEGER' &&
        !db.prepare("SELECT 1 FROM pragma_index_list(?) WHERE origin='pk'").get(t.name)
      if (col.generated === 'rowid' && !rowID)
        throw new Error(`"${t.name}"."${col.name}" must be an INTEGER PRIMARY KEY alias for SQLite rowid. Use integer() for an explicit key.`)
      const affinity = declared.includes('INT')
        ? 'integer'
        : /CHAR|CLOB|TEXT/.test(declared)
          ? 'text'
          : /BLOB/.test(declared) || !declared
            ? 'blob'
            : /REAL|FLOA|DOUB/.test(declared)
              ? 'real'
              : /BOOL/.test(declared)
                ? 'integer'
                : 'real'
      if (affinity !== storage(col) || (!!found.notnull || rowID) === col.nullable)
        throw new Error(`Different type in migration for "${t.name}"."${col.name}"`)
    }
    for (const i of t.indexes) {
      const names = db
        .prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
        .all(i.name)
        .map((r) => r.name)
      const index = db.prepare('SELECT 1 FROM pragma_index_list(?) WHERE name=? AND partial=0').get(t.name, i.name)
      if (!index || !equal(i.columns, names)) throw new Error(`Migrations do not create index "${i.name}"`)
    }
  }
}

export function checkedHistory(dir: string, schema: SchemaIR): History {
  const h = history(dir)
  if (!h.device.length || !equal(schema, h.schema))
    throw new Error('The schema has changed. Run `mofu migrate --name <change>` and review the SQL.')
  verify(schema, h.device)
  for (const [actor, steps] of Object.entries(h.actors)) verify(actorSchema(schema, actor), steps)
  return h
}
