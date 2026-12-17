import assert from 'node:assert/strict'
import { test } from 'node:test'
import { digest, type Manifest } from '@mofu-sync/definition'
import { check } from '../src/check.ts'

const manifest: Manifest = { actor: 'person', tables: [{ name: 'lists', key: ['id'], columns: [{ name: 'id', type: 'text', nullable: false, representation: 'value' }, { name: 'name', type: 'text', nullable: false, representation: 'value' }], paged: false }] }
const definitions = [{ format: 1 as const, digest: digest(manifest), manifest }]
const run = (...sql: string[]) => check(definitions, sql.map((sql, i) => ({ name: `000${i}.sql`, sql })))

// As Drizzle Kit 0.31 writes it where a key changes its type and `person` is new.
const before = 'CREATE TABLE `lists` (`id` integer PRIMARY KEY NOT NULL, `name` text NOT NULL);'
const anew = (person: string) => `PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE \`__new_lists\` (\`person\` text, \`id\` text PRIMARY KEY NOT NULL, \`name\` text NOT NULL);
--> statement-breakpoint
INSERT INTO \`__new_lists\`("person", "id", "name") SELECT ${person}, "id", "name" FROM \`lists\`;--> statement-breakpoint
DROP TABLE \`lists\`;--> statement-breakpoint
ALTER TABLE \`__new_lists\` RENAME TO \`lists\`;`

test('a migration that copies a column the old table lacks is found, and with null in its place all is well', () => {
  assert.match(run(before, anew('"person"')).join(), /^0001\.sql: no such column: "?person/)
  assert.deepEqual(run(before, anew('null')), [])
})

test('tables that do not fit the definition are told, and columns of the device alone are not', () => {
  assert.deepEqual(run('create table lists (person text, id text primary key, name text not null, draft text)'), [])
  assert.deepEqual(run('create table lists (person text not null, id text not null, name text not null, primary key (person, id))'), [])
  assert.deepEqual(run('create table other (id text)'), ['"lists" is synced by "person", and no migration makes it'])
  assert.deepEqual(run('create table lists (id integer not null, name text, primary key (id, name))').length, 3)
  assert.deepEqual(run('create table lists (person text, id text not null, name integer, primary key (person, name))'), [
    '"lists"."name" is INTEGER, and text in the definition',
    '"lists" has the key (name), and (id) in the definition',
  ])
  assert.deepEqual(run('create table lists (person text, id text primary key, name text)'), ['"lists"."name" may be null, and is not in the definition'])
})
