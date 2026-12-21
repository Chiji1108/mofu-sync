import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync, constants as sqlite } from 'node:sqlite'
import { storage, type ColumnIR, type SchemaIR, type TableIR } from '@mofu-sync/definition/schema'
import { type History, verifyDatabase } from './migrations.ts'
import { distinct, member, modelType, rustMember, top } from './names.ts'

export type SqlField = { name: string; type: ColumnIR; table?: string }
export type SqlParameter = SqlField & { list?: true }
export type QueryIR = {
  name: string
  sql: string
  actor?: string
  write: boolean
  parameters: SqlParameter[]
  bindings: string[]
  result: SqlField[]
  reads: string[]
}
type Token = { raw: string; upper: string; depth: number; start: number; name?: string; param?: string }
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const primitive = ['text', 'integer', 'real', 'boolean', 'bytes'] as const
const scalar = (kind: typeof primitive[number], nullable = false): ColumnIR => ({ name: '', kind, nullable, local: true })
const same = (a?: string, b?: string) => a?.toLowerCase() === b?.toLowerCase()

// SQLite itself parses and checks the statement. Token positions let us
// bind repeated named arguments without touching strings, quoted identifiers
// or comments. They also provide conservative hints for type inference.
function lex(sql: string) {
  const tokens: Token[] = []
  const hints: string[][] = []
  let depth = 0
  const scan = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|:[a-zA-Z_][a-zA-Z_0-9]*|[a-zA-Z_\u0080-\uffff][\w$\u0080-\uffff]*|>=|<=|==|!=|<>|./g
  for (const found of sql.matchAll(scan)) {
    const [raw] = found
    if (/^--\s*@/.test(raw)) {
      if (tokens.length) throw new Error('Place SQL annotations before the statement')
      hints.push(raw.replace(/^--\s*@/, '').trim().split(/\s+/))
    }
    if (/^(?:\s|--|\/\*)/.test(raw)) continue
    if (tokens.at(-1)?.raw === ';') throw new Error('Use one SQLite statement per file')
    if (/^[?@$]$/.test(raw) || raw === ':') throw new Error('Use a named parameter like :start')
    const name = identifier.test(raw) ? raw :
      raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') :
      raw.startsWith('`') ? raw.slice(1, -1).replaceAll('``', '`') :
      raw.startsWith('[') ? raw.slice(1, -1) : undefined
    if (raw === ')') depth--
    tokens.push({ raw, upper: raw.toUpperCase(), name, depth, start: found.index, ...(raw.startsWith(':') && { param: raw.slice(1) }) })
    if (raw === '(') depth++
  }
  return { tokens, hints }
}

type Reference = { table: string; column: string; source: string | null }
function inspect(db: DatabaseSync, sql: string) {
  const reads: Reference[] = []
  const writes = new Set<string>()
  const changes: Array<Reference & { action: number }> = []
  db.setAuthorizer((action, table, column, _database, source) => {
    if (action === sqlite.SQLITE_READ && table) {
      // Generated FTS triggers maintain private index tables. Their
      // contents are not app dependencies or returned columns.
      if (!source?.startsWith('_mofu_search_') || !table.startsWith('_mofu_search_'))
        reads.push({ table, column: column ?? '', source })
    } else if ([sqlite.SQLITE_INSERT, sqlite.SQLITE_UPDATE, sqlite.SQLITE_DELETE].includes(action) && table) {
      if (!source) writes.add(table)
      changes.push({ table, action, column: column ?? '', source })
    } else if (![sqlite.SQLITE_FUNCTION, sqlite.SQLITE_SELECT, sqlite.SQLITE_RECURSIVE].includes(action))
      return sqlite.SQLITE_DENY
    return sqlite.SQLITE_OK
  })
  try {
    const statement = db.prepare(sql)
    if (statement.sourceSQL.trim() !== sql.trim()) throw new Error('Use one complete SQLite statement per file')
    return { reads, writes, changes, columns: statement.columns() }
  } finally {
    db.setAuthorizer(null)
  }
}

function field(t: TableIR, name: string): Omit<SqlField, 'name'> | undefined {
  const type = t.columns.find(c => same(c.name, name))
  return type && { type, table: t.name }
}

function declared(schema: SchemaIR, type: string): Omit<SqlField, 'name'> {
  const base = type.replace(/[?!]$/, '')
  const kind = primitive.find(k => k === base)
  if (kind) return { type: scalar(kind, type.endsWith('?')) }
  const parts = base.split('.')
  const table = schema.tables.find(t => same(t.name, parts[0]))
  const found = table && parts.length === 2 && field(table, parts[1]!)
  if (!found) throw new Error('Unknown SQL type ' + type + '. Use a column such as notes.title or ' + primitive.join(', '))
  return { table: found.table, type: {
    ...found.type, nullable: type.endsWith('?') || (!type.endsWith('!') && found.type.nullable),
  } }
}

function hintsFor(schema: SchemaIR, hints: string[][]) {
  let actor: string | undefined
  let database = false
  const reads = new Set<string>()
  const param = new Map<string, Omit<SqlParameter, 'name'>>()
  const result = new Map<string, Omit<SqlField, 'name'>>()
  for (const [key, name, type, ...extra] of hints) {
    if (key === 'database' && !name && !actor && !database) database = true
    else if (key === 'actor' && name && !type && !database && !actor) {
      if (!schema.tables.some(t => t.sync?.actor === name)) throw new Error('Unknown actor ' + name)
      actor = name
    } else if (key === 'reads' && name) {
      for (const item of [name, type, ...extra].filter(Boolean)) {
        if (!schema.tables.some(t => t.name === item)) throw new Error('Unknown dependency ' + item)
        reads.add(item!)
      }
    } else if ((key === 'param' || key === 'result') && name && type && !extra.length && identifier.test(name)) {
      const map = key === 'param' ? param : result
      if (map.has(name)) throw new Error('Duplicate @' + key + ' ' + name)
      if (key === 'param' && type.endsWith('[]')) {
        const item = declared(schema, type.slice(0, -2))
        if (type.endsWith('?[]')) throw new Error('A list cannot contain NULL. Use a separate IS NULL predicate.')
        param.set(name, { ...item, type: { ...item.type, nullable: false }, list: true })
      } else map.set(name, declared(schema, type))
    } else throw new Error('Invalid or repeated @' + key + '. Use @param, @result, @reads, @actor or @database')
  }
  return { actor, database, reads, param, result }
}

function inScope(sql: string, tokens: Token[], tables: TableIR[], actor: string) {
  // Each reference, including one in a subquery or a UNION arm, reads
  // through a same-name CTE. Qualifying a table could shadow that CTE.
  for (const [i, token] of tokens.entries()) {
    if (tokens[i + 1]?.raw === '.' && /^(?:main|temp)$/i.test(token.name ?? token.raw.replaceAll("'", '')))
      throw new Error('Use unqualified table names inside @actor SQL')
  }
  const injected = tables.map(t => {
    const name = quote(t.name)
    return name + ' AS (SELECT * FROM main.' + name + ' WHERE ' + quote(actor) + ' COLLATE BINARY IS :__mofu_actor)'
  }).join(', ')
  if (tokens[0]?.upper !== 'WITH') return 'WITH ' + injected + ' ' + sql
  const first = tokens[tokens[1]?.upper === 'RECURSIVE' ? 2 : 1]!
  return sql.slice(0, first.start) + injected + ', ' + sql.slice(first.start)
}

// Support a deliberately small mutation grammar. SQLite validates both
// statements. The scope comes from the executing session, never from SQL
// arguments. In particular, put the entire original predicate in parentheses.
function scopedWrite(
  sql: string, tokens: Token[], tables: TableIR[], actor: string, inspection: ReturnType<typeof inspect>,
) {
  const update = tokens[0]!.upper === 'UPDATE'
  const index = update ? 1 : 2
  const target = tables[0]
  const where = tokens.find(t => t.depth === 0 && t.upper === 'WHERE')
  const simple = update ? tokens[2]?.upper === 'SET' :
    tokens[0]!.upper === 'DELETE' && tokens[1]?.upper === 'FROM' && tokens[3]?.upper === 'WHERE'
  if (!target || tables.length !== 1 || !simple || !where || !same(tokens[index]?.name, target.name) ||
      tokens.slice(index + 1).some((t, i) =>
        ['FROM', 'SELECT', 'WITH', 'JOIN', 'LIMIT', 'ORDER'].includes(t.upper) ||
        (t.upper === 'IN' && tokens[index + i + 2]?.raw !== '(')))
    throw new Error('Use @actor with a single UPDATE or DELETE and a WHERE filter. Use the scoped ORM for inserts or -- @database for whole-file SQL.')
  const action = update ? sqlite.SQLITE_UPDATE : sqlite.SQLITE_DELETE
  const immutable = [actor, ...target.key, 'rowid', 'oid', '_rowid_']
  for (const change of inspection.changes) {
    if (change.source?.startsWith('_mofu_search_') && change.table.startsWith('_mofu_search_')) continue
    if (change.source || change.table !== target.name || change.action !== action)
      throw new Error('An @actor mutation cannot perform additional writes through triggers or foreign keys')
    if (update && immutable.some(name => same(name, change.column)))
      throw new Error('An @actor mutation cannot change the actor or primary key (' + change.column + ')')
  }
  if (inspection.reads.some(ref => ref.table !== target.name))
    throw new Error('Read a single shared table in an @actor mutation')
  const end = tokens.find(t => !t.depth && (t.upper === 'RETURNING' || t.raw === ';'))?.start ?? sql.length
  if (end <= where.start) throw new Error('Expected a WHERE predicate before RETURNING')
  const begin = where.start + where.raw.length
  // Force ABORT even when the original schema uses ON CONFLICT REPLACE.
  // Replacing a conflicting row could delete a different actor's data.
  const head = update ? 'UPDATE OR ABORT' + sql.slice(tokens[0]!.raw.length, begin) : sql.slice(0, begin)
  const tail = sql.slice(end)
  const predicate = sql.slice(begin, end).trim()
  // Preserve a line break after an end-of-line comment.
  const close = predicate.includes('--') ? '\n)' : ')'
  return head + ' ' + quote(actor) + ' COLLATE BINARY IS :__mofu_actor AND (' +
    predicate + close + (tail.startsWith(';') || !tail ? '' : ' ') + tail
}

function bind(sql: string, parameters: SqlParameter[]) {
  const lists = new Set(parameters.filter(p => p.list).map(p => p.name))
  const { tokens } = lex(sql)
  const bindings: string[] = []
  let at = 0
  let text = ''
  for (const token of tokens) {
    if (!token.param) continue
    bindings.push(token.param)
    // Each collection takes one SQLite binding, independent of its length.
    // json_each returns no rows for [], including in a NOT IN predicate.
    text += sql.slice(at, token.start) + (lists.has(token.param) ? 'SELECT value FROM json_each(?)' : '?')
    at = token.start + token.raw.length
  }
  return { sql: text + sql.slice(at), bindings }
}

type Typed = Omit<SqlField, 'name'>
function columnOf(tables: TableIR[], aliases: Map<string, TableIR>, name: string, qualifier?: string): Typed | undefined {
  const source = qualifier ? aliases.get(qualifier.toLowerCase()) : undefined
  if (qualifier && !source) return
  const fields = (source ? [source] : tables).flatMap(t => field(t, name) ?? [])
  const types = new Set(fields.map(({ type }) =>
    JSON.stringify([type.kind, type.logical, type.extension, type.nullable])))
  return types.size === 1 ? fields[0] : undefined
}

function tableAliases(tokens: Token[], tables: TableIR[]) {
  const aliases = new Map(tables.map(t => [t.name.toLowerCase(), t]))
  for (const [i, token] of tokens.entries()) {
    if (!['FROM', 'JOIN', 'UPDATE', 'INTO'].includes(token.upper)) continue
    const table = tables.find(t => same(t.name, tokens[i + 1]?.name))
    const alias = tokens[i + (tokens[i + 2]?.upper === 'AS' ? 3 : 2)]
    if (table && alias?.name && !['WHERE', 'GROUP', 'LEFT', 'RIGHT', 'JOIN', 'LIMIT', 'ORDER', 'SET', 'ON', 'RETURNING'].includes(alias.upper))
      aliases.set(alias.name.toLowerCase(), table)
  }
  return aliases
}

// Match the values of INSERT ... (columns) VALUES (...) by position,
// including additional rows. Expressions still need explicit types.
function insertTypes(tokens: Token[], tables: TableIR[]) {
  const positions = new Map<number, Typed>()
  const into = tokens.findIndex(t => t.depth === 0 && t.upper === 'INTO')
  if (into < 0 || tokens[into + 2]?.raw !== '(') return positions
  const table = tables.find(t => same(t.name, tokens[into + 1]?.name))
  if (!table) return positions
  const end = tokens.findIndex((t, i) => i > into + 2 && t.depth === 0 && t.raw === ')')
  if (end < 0 || tokens[end + 1]?.upper !== 'VALUES') return positions
  const columns = tokens.slice(into + 3, end).flatMap(t => t.name ? [t.name] : [])
  let column = 0
  for (let i = end + 2; i < tokens.length; i++) {
    const token = tokens[i]!
    if (!token.depth) {
      if (!['(', ')', ','].includes(token.raw)) break
      if (token.raw === '(') column = 0
    } else if (token.depth === 1) {
      if (token.raw === ',') column++
      if (token.param && ['(', ','].includes(tokens[i - 1]!.raw) && [')', ','].includes(tokens[i + 1]?.raw ?? '')) {
        const found = field(table, columns[column]!)
        if (found) positions.set(i, found)
      }
    }
  }
  return positions
}

function inputTypes(tokens: Token[], tables: TableIR[], hints: Map<string, Omit<SqlParameter, 'name'>>): SqlParameter[] {
  const aliases = tableAliases(tokens, tables)
  const insert = insertTypes(tokens, tables)
  const names = new Map<string, { options: Typed[]; lists: number; uses: number }>()
  const comparison = new Set(['=', '==', '<', '>', '<=', '>=', '<>', '!=', 'IS', 'LIKE', 'GLOB'])
  const column = (at: number) => {
    if (tokens[at + 1]?.raw === '.') at += 2
    const name = tokens[at]?.name
    if (name) return columnOf(tables, aliases, name, tokens[at - 1]?.raw === '.' ? tokens[at - 2]?.name : undefined)
  }
  const ranges = new Map<number, Typed>()
  const lists = new Set<number>()
  for (const [i, token] of tokens.entries()) {
    if (token.upper !== 'BETWEEN' && token.upper !== 'IN') continue
    const field = column(i - (tokens[i - 1]?.upper === 'NOT' ? 2 : 1))
    if (token.upper === 'BETWEEN') {
      // Only direct bounds. Expressions and subqueries need annotations.
      if (field && tokens[i + 2]?.upper === 'AND') {
        ranges.set(i + 1, field)
        ranges.set(i + 3, field)
      }
      continue
    }
    if (tokens[i + 1]?.raw !== '(') continue
    if (tokens[i + 2]?.param && tokens[i + 3]?.raw === ')') lists.add(i + 2)
    if (!field) continue
    for (let at = i + 2; tokens[at]?.param; at += 2) {
      const separator = tokens[at + 1]?.raw
      if (separator !== ',' && separator !== ')') break
      ranges.set(at, field)
      if (separator === ')') break
    }
  }
  for (const [i, token] of tokens.entries()) {
    const name = token.param
    if (!name) continue
    if (/^(__mofu_|__proto__$|prototype$|constructor$)/i.test(name)) throw new Error('Reserved parameter :' + name)
    const entry = names.get(name) ?? { options: [], uses: 0, lists: 0 }
    names.set(name, entry)
    entry.uses++
    if (lists.has(i)) entry.lists++
    const previous = tokens[i - 1]?.upper ?? ''
    const next = tokens[i + 1]?.upper
    let inferred = insert.get(i) ?? ranges.get(i)
    if (['LIMIT', 'OFFSET'].includes(previous) || (previous === ',' && tokens[i - 3]?.upper === 'LIMIT'))
      inferred = { type: scalar('integer') }
    else if (previous === 'NOT' && tokens[i - 2]?.upper === 'IS') inferred = column(i - 3)
    else if (comparison.has(previous)) inferred = column(i - 2)
    else if (next === 'IS' && tokens[i + 2]?.upper === 'NOT') inferred = column(i + 3)
    else if (comparison.has(next ?? '')) inferred = column(i + 2)
    if (inferred) entry.options.push(inferred)
  }
  const parameters = [...names].map(([name, { options, uses, lists }]): SqlParameter => {
    const explicit = hints.get(name)
    hints.delete(name)
    const list = explicit ? !!explicit.list : lists > 0
    if (list && uses !== lists)
      throw new Error('Use :' + name + ' only as the sole parameter of IN (:' + name + ') or declare a separate scalar')
    const inferred = explicit ?? options[0] ?? columnOf(tables, aliases, name)
    if (!inferred) throw new Error('Cannot infer :' + name + '. Add -- @param ' + name + ' <type>')
    const type = inferred.type
    if (type.extension || ['map', 'set', 'attachment'].includes(type.kind))
      throw new Error('Bind a scalar for :' + name + '. Use the generated table API for structured values')
    for (const option of options) {
      if (storage(option.type) !== storage(type) && !(['real', 'integer'].includes(storage(option.type)) && ['real', 'integer'].includes(storage(type))))
        throw new Error('Conflicting types for :' + name + '. Bind separate parameters or CAST the expression')
    }
    if (!explicit && options.some(o => JSON.stringify(o.type.logical) !== JSON.stringify(type.logical)))
      throw new Error('Ambiguous domains for :' + name + '. Use separate parameters or -- @param')
    if (list) {
      if (type.kind === 'bytes')
        throw new Error('Cannot bind a list of BLOBs for :' + name + '. Compare one BLOB with = or declare a scalar')
      return { name, ...inferred, type: { ...type, nullable: false }, list: true }
    }
    return { name, ...inferred }
  })
  for (const name of hints.keys()) throw new Error('Unused @param ' + name)
  distinct(parameters.map(p => member(p.name)), 'SQL parameters')
  distinct(parameters.map(p => rustMember(p.name)), 'SQL parameters')
  return parameters
}

// Recognize whole, aliased aggregates only. A COUNT inside a larger
// expression (including a scalar subquery) says nothing about its result.
function aggregateTypes(tokens: Token[], tables: TableIR[]) {
  const inferred = new Map<string, Typed>()
  const aliases = tableAliases(tokens, tables)
  const topLevel = tokens.filter(t => t.depth === 0)
  const root = topLevel.findLastIndex(t => t.upper === 'SELECT' || t.upper === 'RETURNING')
  if (root < 0 || topLevel.some(t => ['UNION', 'EXCEPT', 'INTERSECT'].includes(t.upper))) return inferred
  for (let i = root + 1; i < topLevel.length; i++) {
    if (topLevel[i]!.upper === 'FROM') break
    const [fn, open, close, keyword, alias] = topLevel.slice(i)
    if (i > root + 1 && topLevel[i - 1]!.raw !== ',') continue
    if (!fn || open?.raw !== '(' || close?.raw !== ')' || keyword?.upper !== 'AS' || !alias?.name) continue
    if (fn.upper === 'COUNT') inferred.set(alias.name, { type: scalar('integer') })
    if (fn.upper === 'TOTAL' || fn.upper === 'AVG') inferred.set(alias.name, { type: scalar('real', fn.upper === 'AVG') })
    if (!['SUM', 'MIN', 'MAX'].includes(fn.upper)) continue
    const args = tokens.filter(t => t.start > open.start && t.start < close.start && t.upper !== 'DISTINCT')
    const name = args.at(-1)?.name
    if (!name || (args.length !== 1 && !(args.length === 3 && args[1]?.raw === '.'))) continue
    const column = columnOf(tables, aliases, name, args.length === 3 ? args[0]?.name : undefined)
    if (!column) continue
    if (fn.upper === 'SUM') {
      const kind = storage(column.type)
      if (kind === 'real' || kind === 'integer') inferred.set(alias.name, { type: scalar(kind, true) })
    } else inferred.set(alias.name, { ...column, type: { ...column.type, nullable: true } })
  }
  return inferred
}

export function compileQuery(db: DatabaseSync, schema: SchemaIR, name: string, source: string): QueryIR {
  if (!identifier.test(name) || /^(__proto__|constructor|prototype)$/i.test(name)) throw new Error('Use a query file name such as recentNotes.sql')
  const { tokens: all, hints } = lex(source)
  const first = all[0]
  if (source.includes('\0') || !first || !['SELECT', 'WITH', 'VALUES', 'DELETE', 'INSERT', 'UPDATE'].includes(first.upper))
    throw new Error('Expected SELECT, WITH, VALUES, INSERT, UPDATE or DELETE')
  const last = all.at(-1)!
  const raw = source.slice(first.start, last.start + last.raw.length)
  const { tokens } = lex(raw)
  const { actor, database, reads, param, result: declaredResults } = hintsFor(schema, hints)
  const initial = inspect(db, raw)
  const write = initial.writes.size > 0
  for (const { table } of initial.reads) {
    if (schema.tables.some(t => t.name === table)) reads.add(table)
    else if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='view' AND name=?").get(table))
      throw new Error('Unknown dependency ' + table + '. Include its table in the schema')
  }
  const tables = schema.tables.filter(t => reads.has(t.name) || initial.writes.has(t.name))
  if ([...initial.writes].some(n => !tables.some(t => t.name === n))) throw new Error('Write to a declared table')
  const shared = tables.filter(t => t.sync)
  if (shared.length && !actor && !database) {
    const hint = write && !['UPDATE', 'DELETE'].includes(first.upper) ? '-- @database' : '-- @actor ' + shared[0]!.sync!.actor + ' or -- @database'
    throw new Error('Choose a scope for ' + shared[0]!.name + ' with ' + hint)
  }
  if (actor && (!shared.length || shared.some(t => t.sync?.actor !== actor)))
    throw new Error('Query must read a shared table and stay inside the ' + actor + ' actor')
  const statement = !actor ? raw : write ? scopedWrite(raw, tokens, shared, actor, initial) : inScope(raw, tokens, shared, actor)
  const parameters = inputTypes(tokens, tables, param)
  const prepared = bind(statement, parameters)
  const checked = inspect(db, prepared.sql)
  if (prepared.bindings.filter(b => b === '__mofu_actor').length !== (actor ? shared.length : 0))
    throw new Error('Invalid actor parameter')
  if (actor && write) {
    if (checked.writes.size !== 1 || !checked.writes.has(shared[0]!.name) ||
        !checked.reads.some(ref => ref.table === shared[0]!.name && ref.column === actor && !ref.source))
      throw new Error('Cannot prove the actor filter on this write')
  } else if (actor) {
    if (checked.writes.size) throw new Error('Cannot modify rows in an @actor request')
    for (const ref of checked.reads) {
      if (shared.some(t => t.name === ref.table) && ref.source !== ref.table)
        throw new Error('Cannot prove the actor filter on ' + ref.table + '. Read the table directly instead of through a view')
    }
  }
  const optional = tokens.some(t => ['LEFT', 'RIGHT', 'FULL', 'UNION', 'EXCEPT', 'INTERSECT'].includes(t.upper))
  const aggregates = aggregateTypes(tokens, tables)
  const result = checked.columns.map(meta => {
    const name = meta.name
    if (!identifier.test(name) || /^(__proto__|constructor|prototype)$/i.test(name))
      throw new Error('Give the result ' + name + ' an alias, such as AS total')
    const explicit = declaredResults.get(name)
    declaredResults.delete(name)
    const t = tables.find(t => t.name === meta.table)
    const origin = t && meta.column ? field(t, meta.column) : undefined
    const found = explicit ?? origin ?? aggregates.get(name)
    if (!found) throw new Error('Cannot infer result ' + name + '. Add -- @result ' + name + ' <type> or <type>? for NULL')
    if (origin && storage(origin.type) !== storage(found.type))
      throw new Error('Wrong declared type for ' + name + '. Use ' + origin.type.kind + ' or a CAST')
    const type = !explicit && origin && optional ? { ...found.type, nullable: true } : found.type
    return { name, ...found, type }
  })
  for (const name of declaredResults.keys()) throw new Error('Unused @result ' + name)
  if (!write && !result.length) throw new Error('Expected a readable statement')
  distinct(result.map(c => member(c.name)), 'SQL result. Use AS to name each column')
  distinct(result.map(c => rustMember(c.name)), 'SQL result. Use AS to name each column')
  return { name, ...prepared, ...(actor && { actor }), write, parameters, result, reads: [...reads].sort() }
}

/** Compile against the final migrated device schema, never a user's live database. */
export function queries(dir: string, input: string | undefined, history: History): QueryIR[] {
  if (!input) return []
  const folder = resolve(dir, input)
  const files = readdirSync(folder).filter(f => f.endsWith('.sql')).sort()
  const db = new DatabaseSync(':memory:', { allowExtension: false, enableDoubleQuotedStringLiterals: false })
  try {
    verifyDatabase(db, history.schema, history.device)
    const plans = files.map(file => {
      try {
        return compileQuery(db, history.schema, file.slice(0, -4), readFileSync(join(folder, file), 'utf8'))
      } catch (error) {
        throw new Error(join(input, file) + ': ' + (error instanceof Error ? error.message : String(error)))
      }
    })
    distinct(plans.map(p => top(p.name)), 'query names')
    distinct(plans.map(p => modelType(p.name)), 'query result types')
    distinct(plans.map(p => rustMember(p.name)), 'Rust query names')
    return plans
  } finally {
    db.close()
  }
}
