// The order of arrival on a device: the expression, run by SQLite on tables as
// a client would keep them.

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { asc, eq, sql, type SQL } from 'drizzle-orm'
import { alias, blob, integer, primaryKey, QueryBuilder, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { arrival } from '../src/index.ts'

// `key`, `actor` and `arrival` are columns of Mofu's table too.
const messages = sqliteTable('messages', { id: text().primaryKey(), workspace: text().notNull(), key: text(), arrival: text() })
// Two actors may hold one key where the actor is part of the device's key.
const lines = sqliteTable('lines', { actor: text().notNull(), day: integer().notNull(), id: blob({ mode: 'buffer' }).notNull() }, (t) => [primaryKey({ columns: [t.actor, t.day, t.id] })])

function device() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    create table messages (id text primary key, workspace text not null, "key" text, arrival text);
    create table lines (actor text not null, day integer not null, id blob not null, primary key (actor, day, id));
    create table mofu_arrival (actor text not null, "table" text not null, "key" text not null, arrival integer not null, primary key (actor, "table", "key"));
  `)
  const all = (query: { toSQL(): { sql: string; params: unknown[] } }) => {
    const { sql: text, params } = query.toSQL()
    return db.prepare(text).all(...(params as string[])).map((row) => Object.values(row))
  }
  return { db, all }
}
const q = new QueryBuilder()
const last = (by: SQL) => sql`${by} asc nulls last`

test('rows are ordered as they arrived, and one not yet confirmed is last and null', () => {
  const { db, all } = device()
  db.exec(`
    insert into messages values ('a', 'A', 'x', 'x'), ('b', 'A', 'x', 'x'), ('it''s', 'A', 'x', 'x');
    insert into mofu_arrival values ('A', 'messages', quote('b'), 7), ('A', 'messages', quote('it''s'), 5), ('A', 'tasks', quote('a'), 1), ('B', 'messages', quote('a'), 1);
  `)
  const at = arrival(messages, messages.workspace)
  assert.deepEqual(all(q.select({ id: messages.id, at: at.as('at') }).from(messages).where(eq(messages.workspace, 'A')).orderBy(last(at))), [["it's", 5], ['b', 7], ['a', null]])
  db.exec(`insert into mofu_arrival values ('A', 'messages', quote('a'), 9)`)
  assert.deepEqual(all(q.select({ id: messages.id }).from(messages).orderBy(last(at))), [["it's"], ['b'], ['a']])
})

test('a key of several columns, a blob among them, and the same key in two actors', () => {
  const { db, all } = device()
  db.exec(`
    insert into lines values ('A', 1, x'00ff'), ('A', 2, x'00ff'), ('B', 1, x'00ff');
    insert into mofu_arrival select actor, 'lines', quote(day) || ',' || quote(id), case actor when 'A' then 10 - day else 3 end from lines;
  `)
  const at = arrival(lines, lines.actor)
  assert.deepEqual(all(q.select({ actor: lines.actor, day: lines.day, at: at.as('at') }).from(lines).orderBy(asc(lines.actor), at)), [['A', 2, 8], ['A', 1, 9], ['B', 1, 3]])
})

test('of a table under another name', () => {
  const { db, all } = device()
  db.exec(`insert into messages values ('a', 'A', null, null); insert into mofu_arrival values ('A', 'messages', quote('a'), 4)`)
  const m = alias(messages, 'm')
  assert.deepEqual(all(q.select({ at: arrival(m, m.workspace).as('at') }).from(m)), [[4]])
})
