/** The Worker authenticates the caller before selecting a Durable Object.
 * A session is a single sign-in, independent of both device and account. */
export type Session = { id: string; expiresAt: number }
export type Principal = { identity: string; installation?: string; session?: Session }
export type Target = { kind: string; id: string; socket: boolean }
export type Authenticate = (request: Request, target: Target) => Principal | null | Promise<Principal | null>

export const expired = (session: Session | undefined) =>
  !!session && (!session.id || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Date.now())

/** Close the race where a previously authenticated request reaches the
 * actor after endSession. Never store credentials, only a session ID. */
export class SessionBlocks {
  private readonly sql: DurableObjectStorage['sql']
  private ready = false
  next = Infinity
  constructor(state: DurableObjectState) {
    this.sql = state.storage.sql
  }
  /** A block must also expire after eviction with no connected sockets. */
  resume() {
    this.ready =
      this.sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='_mofu_session_blocks'").toArray().length > 0
    this.sweep()
  }
  private start() {
    if (this.ready) return
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS _mofu_session_blocks (identity TEXT NOT NULL, session TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY(identity,session)) WITHOUT ROWID',
    )
    this.sql.exec('CREATE INDEX IF NOT EXISTS _mofu_blocks_until ON _mofu_session_blocks(until)')
    this.ready = true
    this.sweep()
  }
  valid(identity: string, session?: Session) {
    if (!session) return true
    if (expired(session)) return false
    if (!this.ready || this.next === Infinity) return true
    return !this.sql.exec('SELECT 1 FROM _mofu_session_blocks WHERE identity=? AND session=?', identity, session.id).toArray()
      .length
  }
  block(identity: string, id: string, until: number) {
    if (!identity || !id || !Number.isSafeInteger(until)) throw new Error('Invalid session')
    if (until <= Date.now()) return
    this.start()
    this.sql.exec(
      'INSERT INTO _mofu_session_blocks VALUES(?,?,?) ON CONFLICT DO UPDATE SET until=max(until,excluded.until)',
      identity,
      id,
      until,
    )
    this.next = Math.min(this.next, until)
  }
  sweep() {
    if (!this.ready) return
    this.sql.exec('DELETE FROM _mofu_session_blocks WHERE until<=?', Date.now())
    this.next = Number(this.sql.exec('SELECT min(until) AS n FROM _mofu_session_blocks').one().n ?? Infinity)
  }
}
