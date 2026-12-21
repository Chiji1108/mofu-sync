import type { SchemaIR, TableIR } from '@mofu-sync/definition/schema'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual as equal } from 'node:util'

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
export const searchName = (name: string) => '_mofu_search_' + Buffer.from(name).toString('hex')
const names = (t: TableIR) => {
  // FTS creates its own shadow tables with suffixes. Keep the virtual
  // table name independent of user-controlled suffixes and punctuation.
  const index = searchName(t.name)
  return { index, map: index + '_keys', keys: t.key.map((_, i) => 'k' + i) }
}

/** Emit the same predicate in all client languages. The single MATCH
 * argument is a literal FTS phrase, never an expression from the user. */
export function searchPlan(t: TableIR) {
  const { index, map, keys } = names(t)
  const { columns, tokenizer } = t.search!
  const ids = t.key.map(k => quote(k) + ' COLLATE BINARY').join(',')
  const match = '(' + ids + ') IN (SELECT ' + keys.join(',') + ' FROM ' + index +
    ' JOIN ' + map + ' ON ' + map + '.id=' + index + '.rowid WHERE ' + index + ' MATCH ?)'
  const short = tokenizer === 'trigram'
    ? '(' + columns.map(c => 'instr(lower(coalesce(' + quote(c) + ",'')),lower(?))>0").join(' OR ') + ')'
    : undefined
  return { match, short, count: columns.length }
}

function indexDDL(t: TableIR) {
  const { index, map, keys } = names(t)
  const { columns, tokenizer } = t.search!
  const table = quote(t.name)
  const terms = columns.map((_, i) => 'v' + i)
  const values = (fields: string[], source: string) => fields.map(c => source + '.' + quote(c)).join(',')
  const lookup = (source: string) => keys.map((k, i) =>
    k + ' COLLATE BINARY = ' + source + '.' + quote(t.key[i]!)).join(' AND ')
  // An implicit SQLite rowid can change on VACUUM. The map provides
  // stable integer docids even for composite keys and WITHOUT ROWID tables.
  const createMap = `CREATE TABLE ${map} (id INTEGER PRIMARY KEY, ${keys.map(k => k + ' NOT NULL').join(',')}, UNIQUE(${keys}))`
  const createIndex = `CREATE VIRTUAL TABLE ${index} USING fts5(${terms}, tokenize='${tokenizer}')`
  const backfill = [
    `INSERT INTO ${map}(${keys}) SELECT ${values(t.key, 't')} FROM ${table} t`,
    `INSERT INTO ${index}(rowid,${terms}) SELECT m.id,${values(columns, 't')} FROM ${table} t JOIN ${map} m ON ${keys.map((k, i) => 'm.' + k + ' COLLATE BINARY = t.' + quote(t.key[i]!)).join(' AND ')}`,
  ]
  const erase = (source: string) =>
    `DELETE FROM ${index} WHERE rowid=(SELECT id FROM ${map} WHERE ${lookup(source)})`
  const remove = [erase('OLD'), `DELETE FROM ${map} WHERE ${lookup('OLD')}`]
  // REPLACE may skip a delete trigger on connections with recursive_triggers
  // disabled. Reusing the same key must still remove the previous tokens.
  const put = [
    erase('NEW'),
    `INSERT INTO ${map}(${keys}) SELECT ${values(t.key, 'NEW')} WHERE NOT EXISTS (SELECT 1 FROM ${map} WHERE ${lookup('NEW')})`,
    `INSERT INTO ${index}(rowid,${terms}) SELECT id,${values(columns, 'NEW')} FROM ${map} WHERE ${lookup('NEW')}`,
  ]
  const changed = [...new Set([...t.key, ...columns])].map(c =>
    'OLD.' + quote(c) + ' COLLATE BINARY IS NOT NEW.' + quote(c)).join(' OR ')
  const triggers = [
    ['insert', put],
    ['update', [...remove, ...put]],
    ['delete', remove],
  ] as const
  const ddl = triggers.map(([op, statements]) =>
    `CREATE TRIGGER ${index}_${op} AFTER ${op.toUpperCase()} ON ${table}` +
    (op === 'update' ? '\nWHEN ' + changed : '') + '\nBEGIN\n  ' + statements.join(';\n  ') + ';\nEND')
  const objects = new Map([[map, createMap], [index, createIndex]])
  triggers.forEach(([op], i) => objects.set(index + '_' + op, ddl[i]!))
  return {
    objects,
    create: [createMap, createIndex, ...backfill, ...ddl],
    drop: [...triggers.map(([op]) => 'DROP TRIGGER ' + index + '_' + op), 'DROP TABLE ' + index, 'DROP TABLE ' + map],
  }
}

/** Drop old search triggers before a rename. Build new ones only after
 * every source column and index is present. No application table is rebuilt. */
export function searchChanges(before: SchemaIR, after: SchemaIR) {
  const needed = (t: TableIR, other: SchemaIR) => t.search &&
    !equal(t.search, other.tables.find(row => row.name === t.name)?.search)
  return {
    drop: before.tables.flatMap(t => needed(t, after) ? indexDDL(t).drop : []),
    create: after.tables.flatMap(t => needed(t, before) ? indexDDL(t).create : []),
  }
}

export function verifySearch(db: DatabaseSync, t: TableIR) {
  if (!t.search) return
  const read = db.prepare('SELECT sql FROM sqlite_schema WHERE name=?')
  for (const [name, ddl] of indexDDL(t).objects) {
    if (read.get(name)?.sql !== ddl) throw new Error('Migrations do not create the search index for "' + t.name + '" (' + name + ')')
  }
  const { index, map, keys } = names(t)
  const fields = [...t.key, ...t.search.columns].map(c => quote(c) + ' COLLATE BINARY')
  const actual = keys.concat(t.search.columns.map((_, i) => 'v' + i))
  const missing = db.prepare(
    `SELECT ${fields} FROM ${quote(t.name)} EXCEPT SELECT ${actual} FROM ${map} JOIN ${index} ON id=${index}.rowid LIMIT 1`,
  ).get()
  if (missing) throw new Error('The search index does not cover every row of "' + t.name + '"')
  db.exec(`INSERT INTO ${index}(${index}) VALUES('integrity-check')`)
}
