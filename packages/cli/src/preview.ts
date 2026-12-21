import { renamed, type Rename } from './rename.ts'
import { constraintErrors } from './constraints.ts'
import { constants, copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { adoptBaseline, existingDDL, type ColumnIR, type Migration, type SchemaIR } from '@mofu-sync/definition/schema'
import { logicalCheck, verifyDatabase, type History } from './migrations.ts'

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const scalar = (db: DatabaseSync, sql: string) => Number(Object.values(db.prepare(sql).get()!)[0])
const has = (db: DatabaseSync, name: string) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)

function remaining(db: DatabaseSync, steps: Migration[]) {
  if (has(db, 'mofu_migrations')) {
    const applied = db.prepare('SELECT name,checksum FROM mofu_migrations ORDER BY name').all()
    for (const [i, row] of applied.entries()) {
      if (row.name !== steps[i]?.name || row.checksum !== steps[i]?.checksum)
        throw new Error(`Different migration history at "${row.name}"`)
    }
    if (applied.length) return steps.slice(applied.length)
  }
  const baseline = steps[0]?.baseline
  return baseline && adoptBaseline(baseline, db.prepare(existingDDL).all()) ? steps.slice(1) : steps
}

// SQLite affinity alone cannot guarantee the values can be read by an SDK.
// Aggregate on SQLite so we do not load whole records or print their values.
function accepts(c: ColumnIR) {
  const v = quote(c.name)
  const type = `typeof(${v})`
  const test = (() => {
    switch (c.kind) {
      case 'integer':
      case 'counter':
        return `${type}='integer' AND ${v} BETWEEN -9007199254740991 AND 9007199254740991`
      case 'real':
        return `${type} IN ('real','integer') AND ${v} BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308`
      case 'boolean':
        return `${type}='integer' AND ${v} IN (0,1)`
      case 'bytes':
        return `${type}='blob'`
      case 'text':
        return `${type}='text'`
      case 'attachment':
      case 'set':
      case 'map':
        return `CASE WHEN ${type}='text' AND json_valid(${v}) THEN json_type(${v})='${c.kind === 'set' ? 'array' : 'object'}' ELSE 0 END`
    }
  })()
  return `CASE WHEN ${v} IS NULL THEN ${+c.nullable} WHEN (${test}) AND (${logicalCheck(c)}) THEN 1 ELSE 0 END`
}

function examine(db: DatabaseSync, schema: SchemaIR, installed: boolean) {
  const errors: string[] = []
  for (const table of schema.tables) {
    const name = quote(table.name)
    const tests = table.columns.map((c, i) => `count(*) FILTER (WHERE NOT (${accepts(c)})) AS c${i}`)
    const counts = db.prepare('SELECT ' + tests.join(',') + ' FROM ' + name).get()!
    for (const [i, c] of table.columns.entries()) {
      const n = Number(counts['c' + i])
      if (n) errors.push(`${name}.${quote(c.name)} has ${n} values incompatible with ${c.logical?.type ?? c.kind} across SDKs`)
    }
    if (!installed && table.sync) {
      const column = quote(table.sync.actor)
      if (db.prepare(`SELECT 1 FROM ${name} WHERE ${column} IS NOT NULL LIMIT 1`).get())
        errors.push(
          `${name} already has rows assigned to ${column}. Leave the actor NULL until the first SDK open, then assign it through a tracked write.`,
        )
    }
  }
  return errors
}

function rows(db: DatabaseSync) {
  const counts = new Map<string, number>()
  for (const row of db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' ORDER BY name").all()) {
    const name = String(row.name)
    if (!/^sqlite_|^_?mofu_/i.test(name)) counts.set(name, scalar(db, 'SELECT count(*) FROM ' + quote(name)))
  }
  return counts
}

// Compare multisets, including duplicates on tables without keys. SQLite
// groups integer 1 with real 1.0 unless the storage class participates.
// Explicit BINARY overrides NOCASE and other declared collations.
function preservationErrors(db: DatabaseSync, original: string, before: Map<string, number>, after: Map<string, number>, mappings: Rename[][]) {
  db.prepare('ATTACH DATABASE ? AS original').run(original)
  db.exec('PRAGMA query_only=ON')
  const fields = db.prepare('SELECT name FROM pragma_table_xinfo(?, ?) WHERE hidden <> 1 ORDER BY cid')
  const columns = (table: string, schema: string) => fields.all(table, schema).map((row) => String(row.name))
  const errors: string[] = []
  for (const [name, count] of before) {
    const table = quote(name)
    const next = renamed(name, mappings)
    if (!after.has(next.table)) {
      errors.push('Missing original table ' + table)
      continue
    }
    const old = columns(name, 'original')
    const current = new Set(columns(next.table, 'main'))
    const removed = old.filter((column) => !current.has(next.column(column)))
    if (removed.length) {
      errors.push(table + ' is missing original columns ' + removed.map(quote).join(', '))
      continue
    }
    if (!count) continue
    const select = old.map((column, i) => '+' + quote(column) + ' AS v' + i).join(', ')
    const mapped = old.map((column, i) => '+' + quote(next.column(column)) + ' AS v' + i).join(', ')
    const group = old.map((_, i) => 'v' + i + ' COLLATE BINARY, typeof(v' + i + ')').join(', ')
    const missing = scalar(
      db,
      `SELECT coalesce(sum(lost), 0) FROM (
      SELECT sum(weight) AS lost FROM (
        SELECT 1 AS weight, ${select} FROM original.${table}
        UNION ALL
        SELECT -1 AS weight, ${mapped} FROM main.${quote(next.table)}
      ) GROUP BY ${group} HAVING sum(weight) > 0
    )`,
    )
    if (missing) errors.push(`${table} would change or remove ${missing} original row${missing === 1 ? '' : 's'}`)
  }
  return errors
}

/** Exercise device SQL on a private online backup including committed WAL
 * entries. Only this copy sees migrations. Never create a project file here. */
export async function preview(path: string, history: History, { preserveData = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'mofu-check-'))
  try {
    const file = join(folder, 'preview.sqlite')
    const source = new DatabaseSync(path, { readOnly: true, allowExtension: false })
    try {
      source.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
      await backup(source, file)
    } finally {
      source.close()
    }
    // Both sides must be the same committed snapshot, even with live writers.
    // Attach the original copy only after all migration statements have run.
    const original = join(folder, 'original.sqlite')
    if (preserveData) copyFileSync(file, original, constants.COPYFILE_FICLONE)
    const db = new DatabaseSync(file, { allowExtension: false, enableDoubleQuotedStringLiterals: false })
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
      const pending = remaining(db, history.device)
      const before = rows(db)
      const installed = has(db, 'mofu_client')
      const userVersion = scalar(db, 'PRAGMA user_version')
      const applicationID = scalar(db, 'PRAGMA application_id')
      if (installed && pending.length) {
        for (const row of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'mofu_*'").all())
          db.exec('DROP TRIGGER ' + quote(String(row.name)))
      }
      try {
        verifyDatabase(db, history.schema, pending)
      } catch (error) {
        if (error instanceof Error && error.message.includes('mofu:')) {
          const errors = constraintErrors(db, history.schema)
          if (errors.length) throw new Error('The migration preview found problems\n' + errors.join('\n'), { cause: error })
        }
        throw error
      }
      const after = rows(db)
      const errors = [...examine(db, history.schema, installed), ...constraintErrors(db, history.schema)]
      if (userVersion !== scalar(db, 'PRAGMA user_version') || applicationID !== scalar(db, 'PRAGMA application_id'))
        errors.push('The migration changed user_version or application_id')
      if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') errors.push('SQLite integrity_check failed')
      if (db.prepare('PRAGMA foreign_key_check').get()) errors.push('SQLite foreign_key_check found a broken reference')
      const mappings = pending.map(m => history.renames[m.name] ?? [])
      if (preserveData) errors.push(...preservationErrors(db, original, before, after, mappings))
      const originalNames = new Map([...before.keys()].map(name => [renamed(name, mappings).table, name]))
      const tables = [...new Set([...originalNames.keys(), ...after.keys()])].map((name) => {
        const original = originalNames.get(name)
        const from = original === undefined ? 0 : before.get(original)!,
          to = after.get(name) ?? 0
        if (from > to)
          errors.push(
            `${quote(name)} would lose ${from - to} ${from - to === 1 ? 'row' : 'rows'} (${from} to ${to}). Review the migration or explicit remapping.`,
          )
        return { name, from, to, ...(original && original !== name && { original }) }
      })
      if (errors.length) throw new Error('The migration preview found problems\n' + errors.join('\n'))
      return { applied: pending.map((m) => m.name), tables, userVersion }
    } finally {
      db.close()
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
