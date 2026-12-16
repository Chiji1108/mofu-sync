import { DatabaseSync } from 'node:sqlite'
import { Core, type Connection } from '../src/index.ts'
import { nodeSql } from './node.ts'
// `node test/progress.ts`: whether a device that is sent parts ever has the last, while the app goes on writing.

const col = (name: string, type: 'text') => ({ name, type, nullable: false, representation: 'value' as const })
const manifest = { actor: 'w', tables: [{ name: 't', key: ['id'], paged: false, columns: [col('id', 'text'), col('v', 'text')] }] }
// 20,000 rows of about 300 bytes; between two parts the app rewrites `per` of them, round and round.
for (const per of [0, 1000, 2000, 3000, 3500, 4000, 5000, 20000]) {
  const db = new DatabaseSync(':memory:')
  db.exec('create table t (id text primary key not null, v text not null)')
  const core = new Core({ sql: nodeSql(db), manifest, newActorId: () => 'a', now: () => 0 })
  core.start(1)
  const text = (n: number) => String(n).padEnd(200, 'x')
  core.transaction(() => { for (let i = 0; i < 20000; i++) core.insert('t', { id: `r${i}`, v: text(0) }, `g${i}`) })
  let parts = 0, bytes = 0, more = false, done = false
  const line: Connection = { client: 'c', identity: 'a', place: null, close: () => {}, send: (m) => { const x = JSON.parse(m); if (x.type !== 'changes') return; parts++; bytes += m.length; more = !!x.more; done = !more } }
  core.hello(line, { type: 'hello', contract: '', client: 'c', account: 'a', actor: null, cursor: null, syncedIdentity: 'a' })
  let at = 0
  while (!done && parts < 200) {
    core.transaction(() => { for (let k = 0; k < per; k++) core.update('t', [`r${at++ % 20000}`], { v: text(at) }) })
    core.next(line)
  }
  console.log(`${per} rows written between two parts: ${done ? 'caught up' : 'NOT caught up'} after ${parts} parts, ${(bytes / 1e6).toFixed(1)} MB sent`)
}
