import { sql } from '../../orm/src/index.ts'
import { comments, notes, notebook, open, preferences } from '../../../examples/notes/generated/mofu.ts'

const out = document.querySelector('#out')!
const say = (line: string) => {
  out.textContent += '\n' + line
}
const signal = AbortSignal.timeout(35_000)
const until = async (test: () => boolean) => {
  while (!test()) {
    signal.throwIfAborted()
    await new Promise((r) => setTimeout(r, 10))
  }
}
let upgrades = 0
window.WebSocket = class extends WebSocket {
  constructor(...args: ConstructorParameters<typeof WebSocket>) {
    upgrades++
    super(...args)
  }
}
const config = {
  server: location.origin + '/sync',
  identity: 'demo',
  token: async () => 'local-test',
  pollInterval: false,
} as const
const file = 'a.sqlite'
const local = await open(file)
// Prevent early COMMIT, including one appended to a SELECT.
for (const command of ['/* early */ END', "SELECT ';'; COMMIT"]) {
  let rejected = false
  try {
    await local.transaction(async (tx) => {
      await tx.insert(notes, { id: 'temp', title: 'partial', notebook: 'home' })
      await tx.sql(command)
    })
  } catch (error) {
    if (!/manages|one SQLite/.test(String(error))) throw error
    rejected = true
  }
  if (!rejected || (await local.from(notes).count()) !== 0) throw new Error('partial transaction')
}
let rolledBack = false
try {
  await local.transaction(async (tx) => {
    const insert = "INSERT INTO notes(id,title,notebook) VALUES ('a', 'raw', 'home')"
    await tx.sql(insert)
    await Promise.allSettled([tx.sql(insert.replace('INSERT', 'INSERT OR ROLLBACK')), tx.sql(insert)])
  })
} catch (error) {
  if (!/rolled back/.test(String(error))) throw error
  rolledBack = true
}
if (!rolledBack || (await local.from(notes).count()) !== 0) throw new Error('auto rollback lost')
await local.insert(notes, { id: 'one', title: 'Tokyo', notebook: 'home', draft: 'private' })
if ((await local.delivery().get()).writes !== 1) throw new Error('missing offline edit')
await local.close()
say('offline row')
const a = await open({ ...config, file })
let followers = 0
const b = await open({
  ...config,
  file,
  token: async () => {
    followers++
    return 'local-test'
  },
})
const c = await open({ ...config, file: "other.sqlite" })
const pull = () => b.actor(notebook, 'home').sync({ signal })
const sync = () => c.actor(notebook, 'home').sync({ signal })
const live = b.from(notes).watch()
const read = () => (live.current.state === 'ready' ? live.current.value[0] : undefined)
const stop = live.subscribe(() => {})
await pull()
say('peer syncing')
if ((await b.notebook('home').delivery().get()).needsSync) throw new Error('the other tab missed the receipt')
await sync()
if ((await c.from(notes).first())?.draft !== null) throw Error('the draft must stay local')
say('leader sent the offline row')
await c.sql('UPDATE notes SET title=? WHERE id=?', ['Kyoto', 'one'])
await sync()
say('explicit')
await Promise.all([pull(), pull()])
say('refresh complete')
await until(() => read()?.title === 'Kyoto')
if (followers !== 0) throw Error('follower sent a request before taking the lock')
if (read()?.draft !== 'private') throw Error('local column changed')
say('invalidation reached the follower')
const scope = b.notebook('home')
// A paged comment is visible after confirmation only in a loaded range.
const thread = scope.actor.partition(comments, 'one')
const release = thread.hold()
await thread.loadNewest({ signal })
let calls = 0
const request = scope.request(async (r) => {
  calls++
  const note = await r.from(notes).first()
  return { draft: note?.draft, count: await r.from(comments).where({ note: 'one' }).count() }
})
const snapshot = request.watch()
let deliveries = 0
const cancel = snapshot.subscribe(() => {
  deliveries++
})
const another = request.watch().subscribe(() => {})
const value = () => {
  const view = snapshot.current
  if (view.state === 'error') throw view.error
  return view.state === 'ready' ? view.value : undefined
}
await until(() => value()?.draft === 'private')
say('snapshot ready')
const baseline = calls
await a.insert(preferences, { id: 1, value: 'system' })
await a.sql("UPDATE notes SET draft='raw' WHERE id='one'")
await until(() => value()?.draft === 'raw')
say('raw observed')
if (calls !== baseline + 1 || deliveries !== 2) throw Error('Expected one shared snapshot per relevant commit')
await a.notebook('home').transaction(async (tx) => {
  await tx.from(notes).where({ id: 'one' }).update({ draft: 'pair' })
  await tx.insert(comments, { id: 'two', note: 'one', body: 'first' })
})
await until(() => value()?.draft === 'pair' && value()?.count === 1)
if (Number(deliveries) !== 3) throw Error('Observed a partial transaction')
cancel()
another()
release()
say('shared snapshots track raw SQL across tabs')
let countCalls = 0
const counter = scope
  .request(async (reader) => {
    countCalls++
    return (await reader.sql('SELECT count(*) AS n FROM notes WHERE notebook=?', [reader.actorID!]))[0]!.n
  })
  .watch()
const stopCounter = counter.subscribe(() => {})
await until(() => counter.current.state === 'ready')
const before = countCalls
await a.sql("UPDATE preferences SET value='light'")
await new Promise((resolve) => setTimeout(resolve, 150))
if (countCalls !== before) throw Error('Unrelated rows invalidated a raw count')
await a.sql("INSERT INTO notes (id, title, notebook) VALUES ('raw-count', 'two', 'home')")
await until(() => counter.current.state === 'ready' && counter.current.value === 2)
stopCounter()
// The other app's tables are intentionally absent from the generated schema.
// A covering index can hide the base table from a naive SQL observer.
await a.sql("CREATE TABLE app_flags(name TEXT PRIMARY KEY, value INTEGER)")
await a.sql("CREATE TABLE app_details(id TEXT PRIMARY KEY, label TEXT)")
await a.sql("CREATE INDEX app_name ON app_details(id, label)")
await a.sql("CREATE VIEW app_info AS SELECT id, label FROM app_details INDEXED BY app_name")
await a.sql("INSERT INTO app_flags VALUES('show',0)")
await a.sql("INSERT INTO app_details VALUES('home','May')")
const extra = scope
  .request(async (reader) => {
    const flags = await reader.sql("SELECT value FROM app_flags WHERE name='show'")
    if (!flags[0]!.value) return 'hidden'
    const details = await reader.sql('SELECT label FROM app_info WHERE id=?', [scope.id])
    return details[0]!.label
  })
  .watch()
const values: unknown[] = []
const end = extra.subscribe(() => {
  if (extra.current.state === 'ready') values.push(extra.current.value)
})
const current = () => {
  if (extra.current.state === 'error') throw extra.current.error
  return values.at(-1)
}
await until(() => current() === 'hidden')
say('flag read')
await a.sql("UPDATE app_flags SET value=1")
await until(() => current() === 'May')
say('view in snapshot')
const projection = scope.from(notes)
  .select({ value: sql<string>`(SELECT label FROM app_info WHERE id=${scope.id})` })
  .watchFirst()
const releaseProjection = projection.subscribe(() => {})
const label = () => {
  if (projection.current.state === 'error') throw projection.current.error
  return projection.current.state === 'ready' && projection.current.value?.value
}
await until(() => label() === 'May')
await a.sql("UPDATE app_details SET label='June'")
await until(() => current() === 'June' && label() === 'June')
releaseProjection()
say('covered read updated')
await a.sql("UPDATE app_flags SET value=0")
await until(() => current() === 'hidden')
end()
if (values.join() !== 'hidden,May,June,hidden') throw Error('Expected distinct results for changing SQL dependencies')
say('existing tables and views observed')

await a.close()
say('destroyed')
await c.sql('UPDATE notes SET title=? WHERE id=?', ['Osaka', 'one'])
await sync()
await pull()
await until(() => read()?.title === 'Osaka')
if (followers === 0 || upgrades !== 0) throw Error('expected the new leader to use only HTTP')
stop()
await Promise.all([b.close(), c.close()])
say('all passed')
