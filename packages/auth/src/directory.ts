import { DurableObject } from 'cloudflare:workers'
import type { Target } from '@mofu-sync/durable-objects'

export const maximumLeaseSeconds = 3600
type TargetRow = { sid: string; kind: string; actor: string; expires: number; attempts: number }
type Receiver = { endSession(identity: string, id: string, until: number): Promise<void> }

/** One instance per identity. The Worker is the only public entry point.
 * A successful admission records its target before the request is
 * forwarded. An end racing that request reaches the same target. */
export abstract class SessionDirectory<Env = unknown> extends DurableObject<Env> {
  protected abstract targets(): Record<string, { getByName(id: string): unknown }>
  private alarmAt = Infinity
  private running?: Promise<void>
  private get sql() {
    return this.ctx.storage.sql
  }
  private get identity() {
    if (!this.ctx.id.name) throw new Error('Name the directory by user ID')
    return this.ctx.id.name
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS logins (
      id TEXT PRIMARY KEY NOT NULL, until INTEGER NOT NULL, ended INTEGER NOT NULL
    ) WITHOUT ROWID`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS recipients (
      sid TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, expires INTEGER NOT NULL,
      due INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(sid,kind,actor)
    ) WITHOUT ROWID`)
    this.sql.exec('CREATE INDEX IF NOT EXISTS pending ON recipients(due) WHERE due IS NOT NULL')
    this.sql.exec('CREATE INDEX IF NOT EXISTS expiry ON recipients(expires)')
    this.sql.exec('CREATE INDEX IF NOT EXISTS logins_expire ON logins(until)')
    void ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = (await ctx.storage.getAlarm()) ?? Infinity
      if (this.alarmAt === Infinity) await this.schedule()
    })
  }

  private disabled() {
    return this.ctx.storage.kv.get<boolean>('disabled') === true
  }

  /** Called after a fresh verification with the application's identity provider. */
  async issue(id: string, expires: number) {
    const now = Date.now()
    if (!id || !Number.isSafeInteger(expires) || expires <= now || expires > now + maximumLeaseSeconds * 1000 || this.disabled())
      return false
    const row = this.sql.exec('SELECT ended FROM logins WHERE id=?', id).toArray()[0]
    if (row?.ended) return false
    this.sql.exec('INSERT INTO logins VALUES(?,?,0) ON CONFLICT DO UPDATE SET until=max(until,excluded.until)', id, expires)
    await this.arm(expires)
    return true
  }

  /** This check is deliberately online, even for a valid signed token. No
   * stale success is cached by an isolate or by an individual sync actor. */
  async admit(id: string, expires: number, target: Target) {
    if (this.disabled() || !Number.isSafeInteger(expires) || expires <= Date.now()) return false
    if (!Object.hasOwn(this.targets(), target.kind)) throw new Error('Unknown session target ' + target.kind)
    if (!this.sql.exec('SELECT 1 FROM logins WHERE id=? AND ended=0 AND until>=?', id, expires).toArray().length) return false
    this.sql.exec(
      `INSERT INTO recipients(sid,kind,actor,expires) VALUES(?,?,?,?)
      ON CONFLICT DO UPDATE SET expires=excluded.expires WHERE recipients.expires<excluded.expires`,
      id,
      target.kind,
      target.id,
      expires,
    )
    await this.arm(expires)
    return true
  }

  /** A revoked session ID must never be reassigned by the provider. A late
   * issue call from a request already in flight cannot resurrect it. */
  async endSession(id: string) {
    if (!id) throw new Error('A session ID is required')
    const now = Date.now()
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO logins VALUES(?,?,1) ON CONFLICT DO UPDATE
        SET ended=1,until=max(until,excluded.until)`,
        id,
        now + maximumLeaseSeconds * 1000,
      )
      this.sql.exec('UPDATE recipients SET due=? WHERE sid=? AND due IS NULL', now, id)
    })
    await this.flush()
  }

  /** Accept a monotonic profile revision. Re-enabling a user never reopens
   * sign-ins that were active when access was suspended. */
  async account(revision: number, disabled: boolean, invalidateThrough = 0) {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Invalid account revision')
    const { kv } = this.ctx.storage
    const previous = kv.get<number>('revision') ?? 0
    if (previous >= revision) return
    // A later enabled snapshot can overtake a suspension. Consume the
    // intervening end-all marker once, together with the new revision.
    if (!Number.isSafeInteger(invalidateThrough) || invalidateThrough < 0 || invalidateThrough > revision)
      throw new Error('Invalid session revocation revision')
    const endAll = disabled || previous < invalidateThrough
    this.ctx.storage.transactionSync(() => {
      kv.put('revision', revision)
      kv.put('disabled', disabled)
      if (endAll) {
        this.sql.exec('UPDATE logins SET ended=1,until=max(until,?)', Date.now() + maximumLeaseSeconds * 1000)
        this.sql.exec('UPDATE recipients SET due=? WHERE due IS NULL', Date.now())
      }
    })
    if (endAll) await this.flush()
  }

  private async arm(at: number) {
    if (at >= this.alarmAt) return
    this.alarmAt = at
    try {
      await this.ctx.storage.setAlarm(at)
    } catch (error) {
      this.alarmAt = Infinity
      throw error
    }
  }
  private async schedule() {
    const n = this.sql
      .exec(
        `SELECT min(t) AS next FROM (
      SELECT min(until) t FROM logins UNION ALL SELECT min(expires) FROM recipients
      UNION ALL SELECT min(due) FROM recipients WHERE due IS NOT NULL)`,
      )
      .one().next
    if (typeof n === 'number') await this.arm(n)
  }

  private async flush() {
    // Persist a wake-up before doing any external work. The HTTP caller
    // already fails closed once the local revocation transaction commits.
    await this.arm(Date.now() + 1000)
    await (this.running ??= this.send().finally(() => {
      this.running = undefined
    }))
    await this.schedule()
  }
  private async send() {
    const targets = this.targets()
    const batch = this.sql
      .exec<TargetRow>(
        `SELECT sid,kind,actor,expires,attempts FROM recipients
      WHERE due<=? ORDER BY due LIMIT 64`,
        Date.now(),
      )
      .toArray()
    for (let i = 0; i < batch.length; i += 8)
      await Promise.all(
        batch.slice(i, i + 8).map(async (r) => {
          try {
            if (r.expires > Date.now()) {
              const target = targets[r.kind]!.getByName(r.actor) as unknown as Receiver
              await target.endSession(this.identity, r.sid, r.expires)
            }
            this.sql.exec(
              'DELETE FROM recipients WHERE sid=? AND kind=? AND actor=? AND expires<=?',
              r.sid,
              r.kind,
              r.actor,
              r.expires,
            )
          } catch {
            const retry = Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(r.attempts, 6))
            this.sql.exec(
              'UPDATE recipients SET due=?,attempts=attempts+1 WHERE sid=? AND kind=? AND actor=?',
              retry,
              r.sid,
              r.kind,
              r.actor,
            )
          }
        }),
      )
  }
  override async alarm() {
    this.alarmAt = Infinity
    const now = Date.now()
    this.sql.exec('DELETE FROM recipients WHERE expires<=?', now)
    this.sql.exec('DELETE FROM logins WHERE until<=?', now)
    if (this.sql.exec('SELECT 1 FROM recipients WHERE due<=? LIMIT 1', now).toArray().length) await this.flush()
    else await this.schedule()
  }
}
