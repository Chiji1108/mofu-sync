// The proposed API of @mofu-sync/better-auth, as types. Nothing here is
// implemented. It is the wiring for one sign-in: Mofu itself takes an
// identity from whatever the app has.

/** The part of a Better Auth instance, on the server, that this uses. */
type Auth = { api: { getSession(context: { headers: Headers }): Promise<{ user: { id: string } } | null> } }
/** The part of a Better Auth client that this uses. */
type AuthClient = { getSession(): Promise<{ data: { session: { token: string } } | null }> }

/**
 * Who is asking: the id of the user whose session the request carries, or
 * null. A browser's request carries it as a cookie, and a native client's
 * as the token it was given.
 */
export declare function identityOf(auth: Auth, request: Request): Promise<string | null>

/**
 * For a client's `token`: the session this person is signed in with. For a
 * browser whose app is not on the same site as its Worker, and so sends no
 * cookie there.
 */
export declare function token(client: AuthClient): () => Promise<string | null>
