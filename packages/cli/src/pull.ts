import { DatabaseSync } from 'node:sqlite'
import { member, upper } from './names.ts'
import { projectFiles } from './init.ts'
import { validateSchema, type ColumnIR, type Migration, type SchemaIR } from '@mofu-sync/definition/schema'
import { sqlTokens } from './sql-tokens.ts'
import { writeMigration } from './migrations.ts'

// SQLite folds only ASCII when resolving table and column identifiers.
const fold = (name: string) => name.replace(/[A-Z]/g, c => c.toLowerCase())

/** Resolve after reading every table. A foreign key may precede its parent,
 * omit the parent column or point back to the declaring table. The baseline
 * owns all SQL constraints, including ones we cannot express as typed joins. */
function references(db: DatabaseSync, schema: SchemaIR, nonBinary: Set<string>, warnings: string[]) {
  const foreignKeys = db.prepare(`
    SELECT id, "table", "from", "to", seq,
      count(*) OVER (PARTITION BY id) AS arity,
      count(*) OVER (PARTITION BY lower("from")) AS uses
    FROM pragma_foreign_key_list(?) ORDER BY id, seq`)
  const parents = new Map(schema.tables.map(t => [fold(t.name), t]))
  const links = new Map(schema.tables.map(t => [t, foreignKeys.all(t.name)]))
  for (const [table, keys] of links) {
    if (keys.length) warnings.push(`"${table.name}" has foreign keys. Check parent order and delete behavior before sync.`)
    for (const key of keys) {
      if (key.seq !== 0) continue
      const field = table.columns.find(c => fold(c.name) === fold(String(key.from)))
      const parent = parents.get(fold(String(key.table)))
      const target = parent?.columns.find(c => c.name === parent.key[0])
      const review = (reason: string) =>
        warnings.push(`"${table.name}"."${key.from}" → "${key.table}" stays in SQL (${reason}).`)
      if (key.arity !== 1) review('composite foreign key')
      else if (key.uses !== 1) review('multiple foreign keys on one column')
      else if (!field || field.generated) review('generated or automatically assigned column')
      else if (!parent || !target || parent.key.length !== 1 || (key.to != null && fold(String(key.to)) !== fold(target.name)))
        review('target must be a single primary key')
      else if (target.nullable) review('nullable parent key')
      else if (nonBinary.has(parent.name)) review('the parent key uses a non-BINARY collation')
      else if (field.kind !== target.kind || (field.kind !== 'integer' && field.kind !== 'text'))
        review('both columns need the same integer or text storage')
      else if (links.get(parent)!.some(k => fold(String(k.from)) === fold(target.name)))
        review('parent key is itself a foreign key')
      else if (table.columns.some(c => member(c.name) === member(field.name) + 'Relation' || upper(c.name) === upper(field.name) + '_RELATION'))
        review('generated relation name conflicts with an existing column')
      else field.references = parent.name
    }
  }
}

/** Reads schema objects only. No rows, PRAGMA user_version changes,
 * checkpoints or writes to the app's migration ledger. */
export function introspect(path: string) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false })
  const warnings: string[] = []
  const nonBinary = new Set<string>()
  const schema: SchemaIR = { version: 1, tables: [] }
  const baseline: NonNullable<Migration['baseline']> = []
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    const internal = new Set(
      db
        .prepare("SELECT name FROM pragma_table_list WHERE type='shadow'")
        .all()
        .map((row) => row.name),
    )
    const objects = db
      .prepare(
        `SELECT type, name, tbl_name, sql FROM sqlite_schema
      WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY rowid`,
      )
      .all()
    for (const row of objects) {
      if (internal.has(row.tbl_name)) continue
      const name = String(row.name)
      if (/^_?mofu_/i.test(name))
        throw new Error(`"${name}" occupies Mofu's reserved namespace. Import an app database before installing Mofu.`)
      baseline.push({ name, sql: String(row.sql) })
      if (row.type !== 'table') continue
      if (/^CREATE VIRTUAL/i.test(String(row.sql))) {
        warnings.push(`"${name}" is a virtual table. Its DDL is preserved and it stays available through SQL.`)
        continue
      }
      const ddl = Array.from(sqlTokens(String(row.sql)), ([raw]) => raw)
        .filter(raw => !/^(?:\s|--|\/\*)/.test(raw))
      const policies = new Set<string>()
      for (const [i, word] of ddl.entries()) {
        if (word.toUpperCase() !== 'ON' || ddl[i + 1]?.toUpperCase() !== 'CONFLICT') continue
        const policy = ddl[i + 2]?.toUpperCase()
        if (policy && /^(REPLACE|IGNORE|FAIL|ROLLBACK)$/.test(policy)) policies.add(policy)
      }
      for (const policy of policies) {
        warnings.push(
          `"${name}" uses ON CONFLICT ${policy}. Mofu uses OR ABORT on shared inserts and updates. Review keys, triggers and raw SQL before sync.`,
        )
      }
      const fields = db.prepare('SELECT * FROM pragma_table_xinfo(?) ORDER BY cid').all(name)
      const key = fields
        .filter((f) => f.pk)
        .sort((a, b) => Number(a.pk) - Number(b.pk))
        .map((f) => String(f.name))
      const keyIndex = db.prepare("SELECT name FROM pragma_index_list(?) WHERE origin='pk'").get(name)
      const hasPKIndex = !!keyIndex
      if (keyIndex) {
        const parts = db.prepare('SELECT name,coll FROM pragma_index_xinfo(?) WHERE "key" ORDER BY seqno').all(keyIndex.name!)
        for (const part of parts) {
          if (String(part.coll).toUpperCase() !== 'BINARY') {
            nonBinary.add(name)
            warnings.push(
              `"${name}"."${part.name}" uses ${part.coll} in its primary key. Mofu sync compares identifiers with BINARY. Check uniqueness and index usage before sharing this table.`,
            )
          }
        }
      }
      const columns: ColumnIR[] = []
      for (const f of fields) {
        const at = `"${name}"."${f.name}"`
        if (f.hidden) {
          warnings.push(`${at} is generated. Query it with SQL.`)
          continue
        }
        const type = String(f.type).toUpperCase()
        const kind = type.includes('INT')
          ? 'integer'
          : /CHAR|CLOB|TEXT/.test(type)
            ? 'text'
            : /BLOB/.test(type) || !type
              ? 'bytes'
              : /REAL|FLOA|DOUB/.test(type)
                ? 'real'
                : /BOOL/.test(type)
                  ? 'boolean'
                  : 'real'
        if (!['INTEGER', 'REAL', 'TEXT', 'BLOB'].includes(type))
          warnings.push(`${at} declares ${type || 'no type'}. Verify ${kind}() against the stored values before enabling sync.`)
        const rowId = type === 'INTEGER' && !!f.pk && key.length === 1 && !hasPKIndex
        const c: ColumnIR = { name: String(f.name), kind, nullable: !f.notnull && !rowId, local: false }
        if (rowId) {
          c.generated = 'rowid'
          warnings.push(`${at} is an integer row ID. Omit it on local inserts. Migrate to globally unique keys before sync.`)
        }
        if (f.pk && c.nullable)
          warnings.push(`${at} permits NULL in SQLite. Verify existing keys and require a non-null value before sync.`)
        if (!rowId && f.dflt_value != null && String(f.dflt_value).toUpperCase() !== 'NULL') {
          const d = String(f.dflt_value)
          if (kind === 'text' && /^'(?:[^']|'')*'$/.test(d)) c.default = d.slice(1, -1).replaceAll("''", "'")
          else if (kind === 'boolean' && /^(true|false|0|1)$/i.test(d)) c.default = /^(true|1)$/i.test(d)
          else if ((kind === 'integer' && Number.isSafeInteger(Number(d))) || (kind === 'real' && Number.isFinite(Number(d))))
            c.default = Number(d)
          else
            warnings.push(
              `${at} has a database default. Its original SQL is preserved. Set an explicit value when inserting with the SDK.`,
            )
        }
        columns.push(c)
      }
      if (db.prepare("SELECT 1 FROM pragma_index_list(?) WHERE origin='u'").get(name))
        warnings.push(`"${name}" has a UNIQUE constraint. Check for conflicts between devices before enabling sync.`)
      const indexes: { name: string; columns: string[] }[] = []
      for (const index of db.prepare("SELECT * FROM pragma_index_list(?) WHERE origin='c' ORDER BY name").all(name)) {
        const parts = db.prepare('SELECT * FROM pragma_index_xinfo(?) WHERE "key" ORDER BY seqno').all(index.name!)
        if (
          index.unique ||
          index.partial ||
          parts.some((p) => p.desc || !p.name || p.coll !== 'BINARY' || !columns.some((c) => c.name === p.name))
        ) {
          warnings.push(`"${index.name}" is preserved in the baseline only. Review uniqueness and custom indexes before sync.`)
          continue
        }
        indexes.push({ name: String(index.name), columns: parts.map((p) => String(p.name)) })
      }
      if (!key.length) warnings.push(`"${name}" has no primary key. Add a stable key before enabling sync.`)
      schema.tables.push({ name, columns, key, indexes })
    }
    references(db, schema, nonBinary, warnings)
    db.exec('ROLLBACK')
  } finally {
    db.close()
  }
  if (!schema.tables.length) throw new Error('No ordinary SQLite tables to import')
  validateSchema(schema)
  return { schema, baseline, warnings }
}

export function declaration(ir: SchemaIR) {
  const constructor = (c: ColumnIR) => c.references ? 'ref' : c.generated === 'rowid' ? 'rowId' : c.kind
  const types = [...new Set(ir.tables.flatMap((t) => t.columns.map(constructor)))].sort()
  const q = (x: unknown) => JSON.stringify(x)
  const entry = (key: string) => (key === '__proto__' ? '["__proto__"]' : q(key))
  return [
    '// Imported tables start on this device only. Review keys and types before adding sync.',
    `import { schema, table, ${types.join(', ')} } from '@mofu-sync/orm/schema'`,
    '',
    'export default schema({',
    ...ir.tables.flatMap((t) => [
      `  ${entry(t.name)}: table({`,
      ...t.columns.map((c) => {
        const nullable = c.nullable ? '.nullable()' : ''
        const initial = c.default === undefined ? '' : '.default(' + q(c.default) + ')'
        return `    ${entry(c.name)}: ${constructor(c)}(${c.references ? q(c.references) : ''})${nullable}${initial},`
      }),
      '  }, {',
      `    key: ${q(t.key.length === 1 ? t.key[0] : t.key)},`,
      ...(t.indexes.length
        ? ['    indexes: {', ...t.indexes.map((i) => `      ${entry(i.name)}: ${q(i.columns)},`), '    },']
        : []),
      '  }),',
    ]),
    '})',
    '',
  ].join('\n')
}

export function pull(source: string, config: string, targets = 'server,typescript,swift,kotlin,rust') {
  const { migrations, write } = projectFiles(config, targets)
  const { schema, baseline, warnings } = introspect(source)
  writeMigration(migrations, schema, 'baseline', baseline)
  write(declaration(schema))
  return { tables: schema.tables.length, warnings }
}
