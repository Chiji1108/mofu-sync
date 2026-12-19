import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Device } from '../../client/src/device.ts'
import type { Change } from '@mofu-sync/server'
import { integer, primaryKey, QueryBuilder, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { definitionOf, nodeDatabase } from '../../client/test/node.ts'
import { arrival, isPending } from '../src/index.ts'

// `arrival` and `isPending` on the table the client really makes, and not on one like it.

test('what Drizzle asks of a row, when it arrived and whether it is answered, is as the client keeps it', async () => {
  const col = (name: string, type: 'text' | 'real' | 'integer') => ({ name, type, nullable: name === 'n', representation: 'value' as const })
  const db = new DatabaseSync(':memory:')
  db.exec('create table marks (actor text not null, room text not null, x real not null, n integer, primary key (actor, room, x))')
  const marks = { name: 'marks', key: ['room', 'x'], paged: false, columns: [col('room', 'text'), col('x', 'real'), col('n', 'integer')] }
  const device = new Device(nodeDatabase(() => db), { identity: 'me', definitions: [definitionOf([marks], 'c', 'actor')] })
  await device.start('me')
  const { session } = await device.open('actor/w')
  await device.welcome(session, { type: 'welcome', actor: 'a', identity: 'i', version: 0, lastBatch: 0, fullResync: true })
  const row = (x: number, arrival: number): Change => ({ table: 'marks', kind: 'insert', key: [`it's`, x], gen: `g${x}`, arrival, values: { room: `it's`, x, n: 0 } })
  await device.receive(session, { type: 'changes', changes: [row(1, 7), row(2.5, 8)], version: 8 })
  const t = sqliteTable('marks', { actor: text().notNull(), room: text().notNull(), x: real().notNull(), n: integer() }, (c) => [primaryKey({ columns: [c.actor, c.room, c.x] })])
  const { sql, params } = new QueryBuilder().select({ x: t.x, arrival: arrival(t, t.actor).as('arrival'), pending: isPending(t, t.actor).as('pending') }).from(t).orderBy(t.x).toSQL()
  const asked = () => db.prepare(sql).all(...(params as string[])).map((r) => Object.values(r))
  assert.deepEqual(asked(), [[1, 7, 0], [2.5, 8, 0]])
  db.exec(`update marks set n = 1 where x = 2.5; insert into marks values ('w', 'r', 3, 1)`)
  assert.deepEqual(asked(), [[1, 7, 0], [2.5, 8, 1], [3, null, 1]])
})
