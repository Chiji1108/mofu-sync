import { syncTokens, type Login, type TokenOptions } from '@mofu-sync/auth'
import type { BetterAuthOptions } from 'better-auth'

type Auth = {
  api: {
    getSession(input: { headers: Headers; query: { disableCookieCache: true } }): Promise<{
      user: { id: string }
      session: { id: string; expiresAt: Date; userId: string }
    } | null>
  }
}
export type ProfileChange = {
  identity: string
  revision: number
  /** A complete, allowlisted snapshot. A null snapshot means deletion. */
  profile: { name: string; image: string | null; suspended: boolean } | null
}
type Queued = {
  revision: number
  user_id: string
  session_id: string | null
  attempts: number
  name: string | null
  image: string | null
  suspended: number
  invalidate_through: number
}
type Options = TokenOptions & {
  database: D1Database
  /** Resolve an installation previously bound to this verified session.
   * Called once at issuance, never on polling or from client headers. */
  installation?(login: Readonly<Omit<Login, 'installation'>>): string | undefined | null | Promise<string | undefined | null>
  profile?(change: ProfileChange): Promise<unknown>
  onError?(error: unknown, revision: number): void
}

/** Better Auth performs a fresh session lookup only at issuance. Use
 * databaseHooks for synchronous revocation and schedule drain() to
 * recover after crashes, bulk deletes and direct D1 changes. */
export function betterAuthSync(options: Options) {
  const tokens = syncTokens(options)
  const { database, sessions } = options
  const databaseHooks = {
    session: {
      delete: {
        before: async (session) => {
          await tokens.endSession(session.userId, session.id)
        },
      },
    },
  } satisfies NonNullable<BetterAuthOptions['databaseHooks']>

  const issue = (request: Request, auth: Auth) =>
    tokens.issue(request, async (req) => {
      const login = await auth.api.getSession({ headers: req.headers, query: { disableCookieCache: true } })
      if (!login || login.user.id !== login.session.userId) return null
      const identity = login.user.id
      const session = { id: login.session.id, expiresAt: login.session.expiresAt.getTime() }
      const installation = await options.installation?.({ identity, session: { ...session } })
      return { identity, session, installation: installation ?? undefined }
    })

  const deliver = async (row: Queued) => {
    const { user_id: identity, revision, session_id: sid } = row
    if (sid) return tokens.endSession(identity, sid)
    const profile = row.name === null ? null : { name: row.name, image: row.image, suspended: !!row.suspended }
    // Shut down sessions before publishing a suspension or deletion.
    await sessions.getByName(identity).account(revision, !profile || profile.suspended, row.invalidate_through)
    await options.profile?.({ identity, revision, profile })
  }
  const snapshot = `SELECT e.*,u.name,u.image,s.user_id IS NOT NULL AS suspended,
    COALESCE((SELECT max(prior.revision) FROM mofu_auth_events prior
      WHERE prior.user_id=e.user_id AND prior.end_all=1 AND prior.revision<=e.revision),0) AS invalidate_through
    FROM mofu_auth_events e LEFT JOIN "user" u ON u.id=e.user_id
    LEFT JOIN mofu_suspended s ON s.user_id=e.user_id`
  const process = async (results: Queued[]) => {
    let delivered = 0
    const completed: D1PreparedStatement[] = []
    for (let i = 0; i < results.length; i += 8) {
      await Promise.all(
        results.slice(i, i + 8).map(async (row) => {
          try {
            await deliver(row)
            completed.push(database.prepare('DELETE FROM mofu_auth_events WHERE revision=?').bind(row.revision))
            delivered++
          } catch (error) {
            const delay = Math.min(300_000, 1000 * 2 ** Math.min(9, row.attempts))
            completed.push(
              database
                .prepare('UPDATE mofu_auth_events SET attempts=attempts+1,due=? WHERE revision=? AND attempts=?')
                .bind(Date.now() + delay, row.revision, row.attempts),
            )
            options.onError?.(error, row.revision)
          }
        }),
      )
      // Bound the number of outstanding RPCs and statements. Lost
      // acknowledgements may replay a revision. The receiver deduplicates.
      if (completed.length) await database.batch(completed.splice(0))
    }
    return { delivered, retrying: results.length - delivered }
  }
  const drain = async (limit = 64) => {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 256) throw new Error('Choose a batch size from 1 to 256')
    const { results } = await database
      // New events use D1's clock. A Worker that began the request before
      // the mutation committed should still be able to drain them now.
      .prepare(snapshot + ' WHERE e.due<=max(?,unixepoch()*1000) ORDER BY e.due,e.revision LIMIT ?')
      .bind(Date.now(), limit)
      .all<Queued>()
    return { ...(await process(results)), full: results.length === limit }
  }
  const suspend = async (identity: string, value = true) => {
    // Prompt delivery to this directory must not be delayed by unrelated
    // changes or by individual session deletions from the same transaction.
    const [, latest] = await database.batch<Queued>([
      database
        .prepare(value ? 'INSERT OR IGNORE INTO mofu_suspended(user_id) VALUES(?)' : 'DELETE FROM mofu_suspended WHERE user_id=?')
        .bind(identity),
      database.prepare(snapshot + ' WHERE e.user_id=? AND e.session_id IS NULL ORDER BY e.revision DESC LIMIT 1').bind(identity),
    ])
    return process(latest!.results)
  }
  return { issue, authenticate: tokens.authenticate, endSession: tokens.endSession, drain, suspend, databaseHooks }
}
