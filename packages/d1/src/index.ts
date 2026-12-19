import type { Manifest } from '@mofu-sync/definition'
import type { Rec } from '@mofu-sync/server'
import { Tables } from './tables.ts'

// A projection as a Worker on a timer: it reads what the actors tell a stream of K2 and keeps it in a D1 database
// (website/content/docs/architecture/(infrastructure)/downstream.mdx). Several may run at once: K2 leases a batch to one reader
// at a time, and the rules by which records are written (tables.ts) do not mind their order.

export type Options = {
  /**
   * The stream the actors tell: its endpoint, `https://<stream id>.k2.cloudflarestorage.com`, and an API token that may consume
   * from it. A Worker's binding to a stream writes and does not read, so this is not one. `subscription` names the readers'
   * place in the stream, where it is another than `mofu`.
   */
  from: { endpoint: string; token: string; subscription?: string }
  to: D1Database
  definition: { manifest: Manifest }
  /**
   * Where the actors are, and the names of all of them. Each is asked to `republish` where this is new, or was away for longer
   * than the stream keeps what it is told.
   */
  actors: { namespace: { getByName(name: string): { republish(): unknown } }; ids(): Promise<string[]> }
  /** How long the stream keeps records, in seconds, where it is another than K2 keeps them unless told: seven days. */
  retention?: number
}

/**
 * What is asked of K2 in one read, and of how many actors everything is asked again in one run. A hundred records are a few hundred
 * statements in one batch, which D1 gives thirty seconds, and are held in memory while they are written.
 */
const AT_ONCE = 100
const ASKED = 50

type Answer<T> = { success: true; result: T } | { success: false; errors: { code: number; message: string }[] }
type Batch = { batch_id: string | null; records: { content: string }[] }

export function projection<Env>(options: (env: Env) => Options): ExportedHandler<Env> {
  return { scheduled: (_, env, ctx) => ctx.waitUntil(read(options(env))) }
}

/**
 * One run: the tables are there, the actors that are to tell everything again are asked, some of them, and the stream is read
 * until it has no more or the time is up. What one read gave is written whole or not at all, as one `batch()`, which D1 counts
 * as one query of the thousand an invocation may make, and is said to be read after it was written: a run that stops in between
 * reads the same again.
 */
export async function read(o: Options, until = Date.now() + 20_000): Promise<{ records: number }> {
  const db = o.to
  const tables = new Tables(o.definition.manifest)
  const retention = (o.retention ?? 7 * 24 * 60 * 60) * 1000
  const k2 = async <T>(path: string, body: object): Promise<T> => {
    const response = await fetch(`${o.from.endpoint}${path}`, { method: 'POST', headers: { authorization: `Bearer ${o.from.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const answer = (await response.json()) as Answer<T>
    if (!answer.success) throw new Error(`mofu: the stream did not answer ${path}: ${answer.errors.map((e) => `${e.code} ${e.message}`).join(', ')}`)
    return answer.result
  }
  await tables.setUp(db)
  // Before anyone is asked, so that what they tell is not missed.
  const { id } = await k2<{ id: string }>('/subscriptions', { name: o.from.subscription ?? 'mofu', start_at: { type: 'earliest' } })

  const now = Date.now()
  const was = await db.prepare('select read_at from mofu_reader').first<{ read_at: number }>()
  if (!was || now - was.read_at > retention) {
    // New, or away for longer than the stream keeps records: what it holds may lack anything. Every actor the app has tells
    // everything again, and what is held of any other is deleted: it ended, and the record that said so is no longer in the stream.
    // All of it at once, and only where no other reader has done so meanwhile: its list would be the newer.
    const ids = await o.actors.ids()
    const asking = ids.map((actor) => db.prepare('insert or ignore into mofu_asking (actor) select ?1 where not exists (select 1 from mofu_reader where read_at >= ?2)').bind(actor, now - retention))
    await db.batch([
      db.prepare('delete from mofu_asking where not exists (select 1 from mofu_reader where read_at >= ?1)').bind(now - retention),
      ...asking,
      ...tables.forget(db, now - retention),
      db.prepare('insert into mofu_reader (one, read_at) values (1, ?1) on conflict (one) do update set read_at = max(read_at, excluded.read_at)').bind(now),
    ])
  }
  const { results: asking } = await db.prepare('select actor from mofu_asking limit ?1').bind(ASKED).all<{ actor: string }>()
  const asked: string[] = []
  try {
    // It returns at once, and the telling is the actor's alarm's. One that cannot be asked stays noted, for the next run.
    for (const { actor } of asking) asked.push((await o.actors.namespace.getByName(actor).republish(), actor))
  } finally {
    if (asked.length > 0) await db.batch(asked.map((actor) => db.prepare('delete from mofu_asking where actor = ?1').bind(actor)))
  }

  const worker_id = crypto.randomUUID()
  let records = 0
  while (Date.now() < until) {
    const batch = await k2<Batch>(`/subscriptions/${id}/consume`, { worker_id, max_records: AT_ONCE })
    if (batch.batch_id === null || batch.records.length === 0) break
    const said = batch.records.flatMap((r) => {
      const rec = told(r.content)
      return rec ? tables.statements(db, rec, now) : []
    })
    try {
      if (said.length > 0) await db.batch(said)
    } catch (e) {
      // Let go at once, so that the records are given again without waiting for the lease to run out.
      await k2(`/subscriptions/${id}/batches/${batch.batch_id}/nack`, { worker_id }).catch(() => {})
      throw e
    }
    await k2(`/subscriptions/${id}/batches/${batch.batch_id}/ack`, { worker_id })
    records += batch.records.length
  }
  // A gone is noted for as long as a record older than it may still come.
  await db.batch([db.prepare('update mofu_reader set read_at = ?1').bind(Date.now()), db.prepare('delete from mofu_gone where at < ?1').bind(now - retention)])
  return { records }
}

/** A record of the stream as an actor told it. None, of what is not one: someone else wrote it. A format this does not know is of a newer actor, and is not passed over. */
function told(content: string): Rec | undefined {
  let rec: Rec
  try {
    rec = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(content), (c) => c.charCodeAt(0))))
  } catch {
    return void console.error('mofu: a record of the stream is not one of an actor, and is passed over')
  }
  if (typeof rec !== 'object' || rec === null || typeof rec.format !== 'number') return void console.error('mofu: a record of the stream is not one of an actor, and is passed over')
  if (rec.format !== 1) throw new Error(`mofu: a record of the stream is in format ${rec.format}, which this projection does not read: it is older than the actor`)
  return rec
}
