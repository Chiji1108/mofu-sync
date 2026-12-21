# A private chat list

A user can join many groups. Opening the inbox reads the user's actor once. Each group computes a per-member preview and unread count, then copies just that summary to the relevant user. A separate event from D1 updates the same user's profile. Both deliveries use durable state and retry.

- [Schema](mofu.schema.ts) and [generated client](generated/client.ts)
- [Group and User Durable Objects](actors.ts) and [scoped inbox subscription](client.ts)
- [Optional Better Auth adapter](auth.ts) and [Worker routes](worker.ts)
- [Guide to derived rows, membership and read markers](../../website/content/docs/build/inbox.mdx)

## Local checks

From the repository root, install the workspace dependencies and run the following commands.

```sh
pnpm --dir examples/inbox generate
pnpm --dir examples/inbox check
pnpm --dir examples/inbox test
```

The tests start private workerd and Miniflare instances. They cover edits to the latest message, visibility, read markers, leaving and rejoining, another account's access, D1 profile delivery, actor admission and revoking one login on two live sockets. Message delivery, profile updates and reading the inbox use only HTTP.

## Connect an application

1. Apply your Better Auth tables in D1, then [the Mofu migration](../../packages/better-auth/migration.sql). The tests reuse [Workspace's D1 migrations](../workspace/server/d1) for this setup.
2. In [the Worker config](cloudflare.config.ts), choose a unique Worker name, D1 binding and issuer. Supply independent random `AUTH_SECRET` and `SYNC_SECRET` values. Check the provider's database schema before disabling introspection. Configure production sign-in methods, trusted origins and rate limits for the application.
3. Call `Group.join` and `Group.leave` only from trusted application code after authorizing membership. The example deliberately has no public invite endpoint. The optional benchmark has private enrollment for its synthetic users only.
4. Exchange the provider session at `POST /api/mofu/token`. Reuse a [renewable provider](../../website/content/docs/guides/sign-in.mdx) across the account's actors. Open the generated client at `/sync` with a different SQLite file per account.
5. Insert a message through `db.group(groupId)`. Call `watchInbox(db, identity, render)` on the receiving device. Release it when the screen closes. To mark a visible message read, send `{"message":"…"}` to `POST /groups/{encodedGroupId}/read` with the sync bearer credential.

The group calculates the exact position itself. A late or repeated request cannot move it back. A copy to the user's actor is asynchronous. The two actors do not commit together.

## Optional Cloudflare measurement

The following command uses the signed-in `cf` account. It allocates a temporary D1 database, a Worker on `workers.dev` and three Durable Object namespaces. Cloudflare resource charges can apply. It never deploys to the application's normal Worker and uses only generated users and messages.

```sh
pnpm --dir examples/inbox run test:cloudflare --deploy
```

[The runner](test/network/deploy.ts) checks a fresh random name, deploys a guarded test entry point, compares 40 polls per mode, exercises session revocation and removes the test resources in `finally`. It checks both the Worker and D1 are gone. If the process is killed, look up **only the exact random name printed at startup** and confirm ownership before manual cleanup.

[The measurement](test/network/suite.ts) warms both paths, alternates between User and Group and balances request order. Timing includes reading the complete HTTP response. An issued token still requires a session-directory RPC on every admission. See [the D1 counts and latency from two deployments](../../website/content/docs/guides/sign-in.mdx#what-happens-on-each-poll).
