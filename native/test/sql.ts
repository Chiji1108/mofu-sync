// Exercise the SQL the clients ship, on SQLite and without a network.
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export const sql = (name: string) => readFileSync(new URL(`../sql/mofu/${name}.sql`, import.meta.url), 'utf8').trim()
export const scripts = (name: string) => sql(name).split('\n-- next\n')

export function claim(db: DatabaseSync, client: string, owner: string) {
  const [create, account] = scripts('claim')
  db.prepare(create!).run(client, owner)
  db.prepare(account!).run(owner)
}

export function install(db: DatabaseSync, spec: any, owner = 'me') {
  for (const s of scripts('catalog')) db.exec(s)
  claim(db, 'device', owner)
  for (const s of scripts('schema')) db.exec(s)
  db.exec('delete from mofu_schema')
  for (const t of spec.tables) db.prepare('insert into mofu_schema values(?,?,?)').run(t.name, spec.actor, JSON.stringify(t))
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'mofu_*'").all())
    db.exec(`DROP TRIGGER "${name}"`)
  db.exec('DROP VIEW IF EXISTS mofu_columns; DROP VIEW IF EXISTS mofu_writes')
  db.exec('CREATE VIEW mofu_columns AS ' + sql('columns'))
  const error = db.prepare(sql('validate')).get()?.error
  if (error) throw new Error(String(error))
  for (const name of ['capture', 'confirm', 'writes', 'replay']) db.exec(sql(name))
  const plans = db.prepare(sql('plan')).all()
  for (const p of plans) {
    for (const s of scripts('triggers')) db.exec(expand(s, p))
  }
  for (const row of db.prepare(sql('observe')).all(JSON.stringify({ schema: spec }))) db.exec(String(row.statement))
  return plans
}
export function expand(s: string, p: any) {
  return s.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (p[key] == null) throw new Error('no ' + key)
    return p[key]
  })
}
export const schema = {
  actor: 'workspace',
  tables: [
    {
      name: 'tasks',
      key: ['id'],
      columns: [
        { name: 'id', type: 'text' },
        { name: 'title', type: 'text' },
        { name: 'done', type: 'integer' },
        { name: 'score', type: 'integer', representation: 'counter' },
        { name: 'data', type: 'blob', nullable: true },
        { name: 'tags', type: 'text', representation: 'set' },
        { name: 'details', type: 'text', representation: 'map' },
      ].map((c) => ({ nullable: false, representation: 'value', ...c })),
      paged: false,
    },
    {
      name: 'notes',
      key: ['id', 'locale'],
      parent: { table: 'tasks', by: ['id'] },
      columns: ['id', 'locale', 'content'].map((name) => ({ name, type: 'text', nullable: false, representation: 'value' })),
      paged: false,
    },
  ],
}
export function database(file = ':memory:', titleConstraint = '') {
  const db = new DatabaseSync(file)
  db.exec(`create table tasks (workspace text, id text primary key not null, title text not null ${titleConstraint}, done integer not null default 0, score integer not null default 0, tags text not null default '[]', details text not null default '{}', data blob, draft text);
    create table notes (workspace text, id text not null, locale text not null, content text not null, primary key(workspace,id,locale));`)
  const plans = install(db, schema)
  return { db, plans }
}
function run(db: DatabaseSync, name: string, ...args: (number | string)[]) {
  let rows: any[] = []
  for (const stmt of scripts(name)) {
    const bound = Object.fromEntries(Array.from(stmt.matchAll(/\?(\d+)/g), (m) => [m[1], args[Number(m[1]) - 1]]))
    rows = db.prepare(stmt).all(bound)
  }
  return rows
}
export function device({ db, plans }: ReturnType<typeof database>, actor = 'workspace/w') {
  const advance = (mode: string, changes: any[], info: any = {}) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      run(db, 'stage', actor, JSON.stringify(changes))
      run(db, 'begin', actor, mode, JSON.stringify(info))
      run(db, 'answer')
      if (mode === 'page') run(db, 'ranges')
      const apply = (name: string, p: any) => db.exec(expand(sql(name), p))
      for (const p of plans) apply('look', p)
      run(db, 'apply')
      for (const p of plans.toReversed()) apply('show-delete', p)
      for (const p of plans) {
        if (p.updates) apply('show-update', p)
        apply('show-insert', p)
      }
      run(db, 'finish')
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  const hello = () => JSON.parse(run(db, 'hello', actor)[0].message)
  const push = () => {
    const b = run(db, 'batch', actor)[0]
    return b && JSON.parse(b.message)
  }
  const full = (changes: any[], version = 1, options = {}) =>
    advance('full', changes, { actor: 'one', identity: 'me', version, ...options })
  const receive = (changes: any[], version: number, options = {}) => advance('changes', changes, { version, ...options })
  hello()
  return { db, advance, hello, push, full, receive }
}
