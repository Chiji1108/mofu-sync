// What a device's queries ask of Mofu's record of a row: the expressions, run by SQLite on tables as
// a client would keep them.

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { asc, eq, not, sql, type SQL } from 'drizzle-orm'
import { alias, blob, integer, primaryKey, QueryBuilder, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { arrival, isPending } from '../src/index.ts'

// `key`, `actor` and `arrival` are columns of Mofu's table too.
const messages = sqliteTable('messages', { id: text().primaryKey(), workspace: text().notNull(), key: text(), arrival: text() })
// Two actors may hold one key where the actor is part of the device's key.
const lines = sqliteTable('lines', { actor: text().notNull(), day: integer().notNull(), id: blob({ mode: 'buffer' }).notNull() }, (t) => [primaryKey({ columns: [t.actor, t.day, t.id] })])

// Named in the database by Drizzle's `casing`.
const notes = sqliteTable('notes', { noteId: text().primaryKey(), heldIn: text().notNull() })

function device() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    create table messages (id text primary key, workspace text not null, "key" text, arrival text);
    create table lines (actor text not null, day integer not null, id blob not null, primary key (actor, day, id));
    create table notes (note_id text primary key, held_in text not null);
    create table mofu_rows (actor text not null, "table" text not null, "key" text not null, arrival integer, pending integer, record blob, primary key (actor, "table", "key"));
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
    insert into mofu_rows (actor, "table", "key", arrival) values ('A', 'messages', quote('b'), 7), ('A', 'messages', quote('it''s'), 5), ('A', 'tasks', quote('a'), 1), ('B', 'messages', quote('a'), 1);
  `)
  const at = arrival(messages, messages.workspace)
  assert.deepEqual(all(q.select({ id: messages.id, at: at.as('at') }).from(messages).where(eq(messages.workspace, 'A')).orderBy(last(at))), [["it's", 5], ['b', 7], ['a', null]])
  db.exec(`insert into mofu_rows (actor, "table", "key", arrival) values ('A', 'messages', quote('a'), 9)`)
  assert.deepEqual(all(q.select({ id: messages.id }).from(messages).orderBy(last(at))), [["it's"], ['b'], ['a']])
})

test('a row whose record has no arrival, as one made again and not confirmed, is null', () => {
  const { db, all } = device()
  db.exec(`insert into messages values ('a', 'A', null, null); insert into mofu_rows values ('A', 'messages', quote('a'), null, null, x'00')`)
  assert.deepEqual(all(q.select({ at: arrival(messages, messages.workspace).as('at') }).from(messages)), [[null]])
})

test('a key of several columns, a blob among them, and the same key in two actors', () => {
  const { db, all } = device()
  db.exec(`
    insert into lines values ('A', 1, x'00ff'), ('A', 2, x'00ff'), ('B', 1, x'00ff');
    insert into mofu_rows (actor, "table", "key", arrival) select actor, 'lines', quote(day) || ',' || quote(id), case actor when 'A' then 10 - day else 3 end from lines;
  `)
  const at = arrival(lines, lines.actor)
  assert.deepEqual(all(q.select({ actor: lines.actor, day: lines.day, at: at.as('at') }).from(lines).orderBy(asc(lines.actor), at)), [['A', 2, 8], ['A', 1, 9], ['B', 1, 3]])
})

test('of a table under another name', () => {
  const { db, all } = device()
  db.exec(`insert into messages values ('a', 'A', null, null); insert into mofu_rows (actor, "table", "key", arrival) values ('A', 'messages', quote('a'), 4)`)
  const m = alias(messages, 'm')
  assert.deepEqual(all(q.select({ at: arrival(m, m.workspace).as('at') }).from(m)), [[4]])
})

test('where Drizzle names the columns in snake case', () => {
  const { db, all } = device()
  db.exec(`insert into notes values ('a', 'A'), ('b', 'A'); insert into mofu_rows (actor, "table", "key", arrival) values ('A', 'notes', quote('a'), 4), ('A', 'notes', quote('b'), 2)`)
  const at = arrival(notes, notes.heldIn)
  assert.deepEqual(all(new QueryBuilder({ casing: 'snake_case' }).select({ id: notes.noteId, at: at.as('at') }).from(notes).orderBy(last(at))), [['b', 2], ['a', 4]])
})

test('a column of the app\'s called as one of Mofu\'s is not taken for it', () => {
  const { db, all } = device()
  const odd = sqliteTable('odd', { key: text().primaryKey(), actor: text().notNull() })
  db.exec(`create table odd ("key" text primary key, actor text not null); insert into odd values ('a', 'A'), ('b', 'A'); insert into mofu_rows (actor, "table", "key", arrival) values ('A', 'odd', quote('a'), 4), ('B', 'odd', quote('b'), 2)`)
  assert.deepEqual(all(q.select({ key: odd.key, at: arrival(odd, odd.actor).as('at') }).from(odd).orderBy(odd.key)), [['a', 4], ['b', null]])
  assert.deepEqual(all(q.select({ at: arrival(odd, odd.actor) }).from(odd).orderBy(odd.key)), [[4], [null]])
})

test('a row is pending while the app\'s write of it is not answered', () => {
  const { db, all } = device()
  db.exec(`
    insert into messages values ('new', 'A', null, null), ('edited', 'A', null, null), ('whole', 'A', null, null), ('untold', 'A', null, null);
    insert into mofu_rows (actor, "table", "key", arrival, pending) values ('A', 'messages', quote('new'), null, 8), ('A', 'messages', quote('edited'), 5, 9), ('A', 'messages', quote('whole'), 6, null), ('B', 'messages', quote('whole'), 6, 3);
  `)
  const waits = isPending(messages, messages.workspace)
  assert.deepEqual(all(q.select({ id: messages.id }).from(messages).where(waits).orderBy(messages.id)), [['edited'], ['new']])
  assert.deepEqual(all(q.select({ id: messages.id, waits: waits.as('waits') }).from(messages).orderBy(messages.id)), [['edited', 1], ['new', 1], ['untold', 0], ['whole', 0]])
  const m = alias(messages, 'm')
  assert.deepEqual(all(q.select({ id: m.id }).from(m).where(not(isPending(m, m.workspace))).orderBy(m.id)), [['untold'], ['whole']])
})
