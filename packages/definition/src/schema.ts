import { logicalFormat, validLogical, type Logical } from './logical.ts'
export { logicalFormat, validLogical, type Logical } from './logical.ts'
import { extensionFormat, portableData, validateExtension, type ExtensionIR } from './extensions.ts'
export type { ExtensionCodec, ExtensionIR, ExtensionWrite } from './extensions.ts'
export { extensionFormat } from './extensions.ts'
import { digest, type ColumnDefinition, type Definition, type TableDefinition } from './index.ts'

/** The portable schema. Policy, credentials and executable code belong to the host. */
export type SchemaIR = { version: 1; tables: TableIR[] }
export type TableIR = {
  name: string
  columns: ColumnIR[]
  key: string[]
  indexes: { name: string; columns: string[] }[]
  sync?: Sync<string>
}
export type ColumnKind = 'text' | 'integer' | 'real' | 'boolean' | 'bytes' | 'counter' | 'set' | 'map' | 'attachment'
export type ColumnIR = {
  name: string
  kind: ColumnKind
  extension?: ExtensionIR
  logical?: Logical
  payload?: string
  nullable: boolean
  local: boolean
  default?: string | number | boolean
}
type Sync<C extends string> = { actor: string; partitionBy?: C; paged?: boolean; parent?: { table: string; by: C[] } }
type Options<T> = { nullable?: boolean; default?: T }
type Column = Omit<ColumnIR, 'name'>
type Table = Omit<TableIR, 'name'>

const column = (kind: ColumnKind, options: Options<string | number | boolean> = {}): Column => ({
  kind,
  nullable: options.nullable ?? false,
  local: false,
  ...(options.default !== undefined && { default: options.default }),
})
export const text = (options?: Options<string>) => column('text', options)
/** A nominal, nonempty text id. Use one name per identity domain. */
export const id = (name: string): Column => ({ ...text(), logical: { type: 'id', name } })
/** The referenced key type is resolved once all tables are known. This is
 * a relationship, not a SQL foreign key: the parent may be on another page. */
export const ref = (table: string, options?: Options<never>): Column => ({
  ...text(options),
  logical: { type: 'ref', table, name: '' },
})
export const enumeration = <const V extends readonly string[]>(
  name: string,
  values: V,
  options?: Options<NoInfer<V[number]>>,
): Column => ({ ...text(options), logical: { type: 'enum', name, values: [...values] } })
/** Gregorian YYYY-MM-DD without a time zone. */
export const dateOnly = (options?: Options<never>): Column => ({ ...text(options), logical: { type: 'date' } })
/** A wall clock time HH:mm:ss, independent of time zone and calendar date. */
export const timeOnly = (options?: Options<never>): Column => ({ ...text(options), logical: { type: 'time' } })
/** UTC milliseconds since the Unix epoch. */
export const instant = (options?: Options<never>): Column => ({ ...column('integer', options), logical: { type: 'instant' } })
export const integer = (options?: Options<number>) => column('integer', options)
export const real = (options?: Options<number>) => column('real', options)
export const boolean = (options?: Options<boolean>) => column('boolean', options)
/** A named binary merge format is supplied separately by TypeScript hosts. */
export const bytes = (options?: Options<never> & { format?: string }): Column => ({
  ...column('bytes', options),
  ...(options?.format !== undefined && { payload: options.format }),
})
/** Adds the difference made on each device. */
export const counter = () => column('counter', { default: 0 })
/** A JSON array of distinct strings and numbers. Changes sync per element. */
export const set = () => column('set', { default: '[]' })
/** A JSON object of scalar values. Changes sync per entry. */
export const map = () => column('map', { default: '{}' })
export const attachment = (options?: Options<never>) => column('attachment', options)
/**
 * A portable type built on Mofu's merge rules. Implement the codec in the
 * named modules. A schema declaring no such column imports none of them.
 */
export function defineExtension(spec: ExtensionIR) {
  portableData(spec)
  validateExtension(spec)
  const extension: ExtensionIR = structuredClone(spec)
  return (options: { nullable?: boolean } = {}): Column => {
    const kind = extension.storage === 'operations' ? 'map' : extension.storage === 'value' ? 'text' : extension.storage
    const base = column(kind, { nullable: options.nullable, ...(extension.empty && { default: kind === 'set' ? '[]' : '{}' }) })
    return { ...base, extension }
  }
}

/** Kept when a remote write changes the row, absent from actor storage and the wire. */
export const local = (type: Column): Column => ({ ...type, local: true })

/** A synced table has a TEXT column named after its actor. A NULL there
 * leaves a row on this device, including rows imported from another app. */
export function table<C extends string, const A extends string = never>(
  columns: Record<C, Column>,
  options: {
    key: NoInfer<C> | NoInfer<C>[]
    indexes?: Record<string, NoInfer<C | A>[]>
    sync?: A | (Sync<NoInfer<C>> & { actor: A })
  },
): Table {
  const sync = typeof options.sync === 'string' ? { actor: options.sync } : options.sync
  const fields = Object.entries<Column>(columns).map(([name, c]) => ({ name, ...c }))
  if (sync && !fields.some((c) => c.name === sync.actor)) fields.push({ name: sync.actor, ...text({ nullable: true }) })
  return {
    columns: fields,
    key: Array.isArray(options.key) ? options.key : [options.key],
    indexes: Object.entries(options.indexes ?? {}).map(([name, columns]) => ({ name, columns })),
    ...(sync && { sync }),
  }
}

const kinds: Record<ColumnKind, ColumnDefinition['type']> = {
  integer: 'integer',
  counter: 'integer',
  boolean: 'integer',
  real: 'real',
  text: 'text',
  set: 'text',
  map: 'text',
  attachment: 'text',
  bytes: 'blob',
}
export const storage = (c: ColumnIR) => kinds[c.kind]
export function schema(tables: Record<string, Table>): SchemaIR {
  const ir: SchemaIR = { version: 1, tables: Object.entries(tables).map(([name, t]) => ({ name, ...t })) }
  for (const t of ir.tables) {
    t.columns = t.columns.map((c) => {
      if (c.logical?.type !== 'ref') return c
      const ref = c.logical
      const target = ir.tables.find((candidate) => candidate.name === ref.table)
      const key = target?.key.filter((k) => k !== target.sync?.actor)
      const id = target?.columns.find((column) => column.name === key?.[0])?.logical
      if (key?.length !== 1 || id?.type !== 'id')
        throw new Error(t.name + '.' + c.name + ': reference requires a single id() key on ' + ref.table)
      return { ...c, logical: { ...ref, name: id.name } }
    })
  }
  validateSchema(ir)
  return ir
}

function distinct(names: string[], what: string) {
  const seen = new Set<string>()
  for (const name of names) {
    if (!name || name.includes('\0') || seen.has(name.toLowerCase()))
      throw new Error(`${what}: invalid or duplicate name "${name}"`)
    seen.add(name.toLowerCase())
  }
}
function portable(name: string) {
  // SQLite's JSON paths, SQL aliases, JS objects and generated identifiers
  // have to agree on names used in sync. Local names are always quoted.
  return /^[A-Za-z_][A-Za-z_0-9]*$/.test(name) && !/^_?mofu_|^sqlite_|^__proto__$|^constructor$|^prototype$/i.test(name)
}
export function validateSchema(ir: SchemaIR) {
  portableData(ir)
  const extensions = new Map<string, ExtensionIR>()
  const domains = new Map<string, string>()
  if (ir.version !== 1) throw new Error('Unknown Mofu schema version')
  distinct(
    ir.tables.flatMap((t) => [t.name, ...t.indexes.map((i) => i.name)]),
    'SQLite schema',
  )
  const byName = new Map(ir.tables.map((t) => [t.name, t]))
  for (const t of ir.tables) {
    const fail = (reason: string): never => {
      throw new Error(`"${t.name}": ${reason}`)
    }
    if (/^_?mofu_|^sqlite_/i.test(t.name)) fail('reserved for Mofu or SQLite')
    distinct(
      t.columns.map((c) => c.name),
      t.name,
    )
    if (!t.columns.length) fail('declare at least one column')
    const field = (name: string) => t.columns.find((c) => c.name === name) ?? fail(`unknown column "${name}"`)
    for (const names of [t.key, ...t.indexes.map((i) => i.columns)]) {
      distinct(names, t.name)
      names.forEach(field)
    }
    for (const i of t.indexes) if (!i.columns.length || /^_?mofu_|^sqlite_/i.test(i.name)) fail(`invalid index "${i.name}"`)
    for (const c of t.columns) {
      if (
        c.payload !== undefined &&
        (c.kind !== 'bytes' || c.local || !t.sync || !/^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(c.payload))
      )
        fail('invalid binary merge format')
      const v = c.default
      if (c.logical) {
        const l = c.logical
        if (
          !['date', 'time', 'instant', 'enum', 'id', 'ref'].includes(l.type) ||
          c.payload ||
          c.extension ||
          c.kind !== (l.type === 'instant' ? 'integer' : 'text')
        )
          fail('invalid logical type on ' + c.name)
        if (
          l.type === 'id' || l.type === 'enum' || l.type === 'ref'
            ? typeof l.name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(l.name)
            : 'name' in l
        )
          fail('choose a portable type name such as TaskID for ' + c.name)
        if (l.type === 'enum') {
          if (
            !Array.isArray(l.values) ||
            !l.values.length ||
            l.values.some((v) => typeof v !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(v))
          )
            fail('expected named enum cases on ' + c.name)
          distinct(l.values, l.name)
        }
        if (l.type === 'ref') {
          const other = byName.get(l.table)
          const key = other?.key.filter((name) => name !== other.sync?.actor)
          const target = other?.columns.find((k) => k.name === key?.[0])
          if (!other || key?.length !== 1 || target?.logical?.type !== 'id' || target.logical.name !== l.name || target.nullable)
            fail('reference ' + c.name + ' must match the id() key of ' + l.table)
          if (other!.sync?.actor !== t.sync?.actor)
            fail('references must stay within one actor kind. Use a copy for another actor.')
        } else if (l.type === 'id' || l.type === 'enum') {
          const wire = logicalFormat(l)
          if (domains.has(l.name) && domains.get(l.name) !== wire) fail('conflicting definitions of ' + l.name)
          domains.set(l.name, wire)
        }
        if (v !== undefined && (l.type !== 'enum' || !validLogical(l, v))) fail('invalid default for ' + c.name)
      }
      if (c.extension) {
        const e = c.extension
        validateExtension(e)
        const expected = defineExtension(e)({ nullable: c.nullable })
        if (c.kind !== expected.kind || v !== expected.default) fail('storage does not match extension ' + e.id)
        if (e.root && t.sync?.parent) fail(e.id + ' must not be deleted through a parent')
        const seen = extensions.get(e.id)
        if (
          seen &&
          Object.keys({ ...seen, ...e }).some(
            (k) => JSON.stringify(seen[k as keyof ExtensionIR]) !== JSON.stringify(e[k as keyof ExtensionIR]),
          )
        )
          fail('conflicting definitions of ' + e.id)
        extensions.set(e.id, e)
        if (t.key.includes(c.name)) fail('use plain values for primary keys')
      }
      if (!Object.hasOwn(kinds, c.kind) || typeof c.nullable !== 'boolean' || typeof c.local !== 'boolean')
        fail(`invalid column "${c.name}"`)
      if (
        v !== undefined &&
        !(c.kind === 'boolean'
          ? typeof v === 'boolean'
          : storage(c) === 'integer'
            ? Number.isSafeInteger(v)
            : storage(c) === 'real'
              ? Number.isFinite(v)
              : storage(c) === 'text' && typeof v === 'string' && !v.includes('\0'))
      )
        fail(`unsupported default on "${c.name}"`)
      if (['counter', 'set', 'map'].includes(c.kind) && c.nullable) fail(`"${c.name}" cannot be nullable`)
    }
    const sync = t.sync
    if (!sync) continue
    const { actor, parent, partitionBy } = sync
    if (actor.toLowerCase() === 'dependencies') fail('actor name collides with dependencies.json')
    if (![t.name, actor, ...t.columns.filter((c) => !c.local).map((c) => c.name)].every(portable))
      fail('use simple, non-reserved identifiers for synced names')
    if (field(actor).kind !== 'text' || field(actor).local || field(actor).extension || field(actor).logical)
      fail(`the actor column "${actor}" must be text`)
    const key = t.key.filter((k) => k !== actor)
    if (!key.length) fail('a synced table needs a stable primary key in addition to its actor')
    if (t.key.includes(actor) && field(actor).nullable) fail('an actor in a primary key must be non-null')
    if (
      t.columns.filter((c) => !c.local && c.name !== actor).length >
      96 - Number(!!parent) - Number(ir.tables.some((c) => c.sync?.parent?.table === t.name))
    )
      fail('too many synced columns')
    for (const c of t.columns)
      if (c.local && !c.nullable && c.default === undefined)
        fail(`local column "${c.name}" needs a default or nullable: true for rows from another device`)
    if (parent && (partitionBy || sync.paged)) fail('a child shares the pages and partition of its parent')
    for (const name of [...key, ...(parent?.by ?? []), ...(partitionBy ? [partitionBy] : [])]) {
      const c = field(name)
      if (name === actor || c.extension || c.local || c.nullable || !['integer', 'real', 'text'].includes(c.kind))
        fail(`"${name}" must be a required synced text, integer or real to identify a row, partition or parent`)
    }
    if (parent) {
      const p = byName.get(parent.table)
      if (p?.sync?.actor !== actor) fail(`parent "${parent.table}" must sync to "${actor}"`)
      const pk = p!.key.filter((k) => k !== actor)
      if (
        pk.length !== parent.by.length ||
        pk.some((k, i) => p!.columns.find((c) => c.name === k)?.kind !== field(parent.by[i]!).kind)
      )
        fail(`parent columns must match "${parent.table}" key in order and type`)
      const seen = new Set([t.name])
      for (let next = p; next; next = byName.get(next.sync?.parent?.table ?? '')) {
        if (seen.has(next.name)) fail('a row cannot follow itself')
        seen.add(next.name)
      }
    }
  }
}

/** Both SDKs and Durable Objects use this projection. Local tables, local
 * columns, defaults and indexes do not participate in contract negotiation. */
export function definitions(ir: SchemaIR): Definition[] {
  validateSchema(ir)
  const actors = new Map<string, TableDefinition[]>()
  for (const t of ir.tables) {
    if (!t.sync) continue
    const { actor, paged = false, partitionBy, parent } = t.sync
    if (!actors.has(actor)) actors.set(actor, [])
    actors.get(actor)!.push({
      name: t.name,
      key: t.key.filter((k) => k !== actor),
      paged,
      columns: t.columns
        .filter((c) => c.name !== actor && !c.local)
        .map((c) => ({
          name: c.name,
          type: storage(c),
          nullable: c.nullable,
          representation: c.payload ? 'payload' : c.kind === 'counter' || c.kind === 'set' || c.kind === 'map' ? c.kind : 'value',
          ...(c.payload && { format: c.payload }),
          ...(c.logical && { format: logicalFormat(c.logical) }),
          ...(c.extension && { format: extensionFormat(c.extension) }),
          ...(c.kind === 'attachment' && { attachment: true }),
        })),
      ...(partitionBy && { partitionBy }),
      ...(parent && { parent }),
    })
  }
  return [...actors].map(([actor, tables]) => {
    const manifest = { actor, tables }
    return { format: 1, digest: digest(manifest), manifest }
  })
}

/** Each statement is bound to a single SQLite transaction on open. An
 * imported baseline is adopted only after comparing its original DDL. */
export type Migration = { name: string; checksum: string; statements: string[]; baseline?: { name: string; sql: string }[] }
export type Bundle = { schema: SchemaIR; definitions: Definition[]; migrations: Migration[] }

// Keep the CLI rehearsal and the first SDK open in agreement. Native SDKs
// use the equivalent query in native/sql/mofu/adopt.sql.
export const existingDDL = `SELECT name, sql FROM sqlite_schema
WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'mofu_*'`

/** Only a fresh file can replay an imported baseline from scratch. */
export function adoptBaseline(baseline: NonNullable<Migration['baseline']>, rows: Record<string, unknown>[]) {
  if (!rows.length) return false
  // A trigger may have the same name as a table.
  const objects = new Map<string, Set<string>>()
  for (const { name, sql } of rows) {
    const existing = objects.get(String(name)) ?? new Set<string>()
    existing.add(String(sql))
    objects.set(String(name), existing)
  }
  for (const obj of baseline) {
    if (!objects.get(obj.name)?.has(obj.sql))
      throw new Error('Existing SQLite schema differs from the baseline at "' + obj.name + '"')
  }
  return true
}
