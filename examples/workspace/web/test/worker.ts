import { readFileSync } from 'node:fs'
import { buildSync } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions, kCurrentWorker } from 'miniflare'

// A Worker of the example's in workerd, with what Miniflare runs of Cloudflare on one's own machine: Durable Objects, D1 with the
// app's migrations applied, and R2. The stream of K2 is `server/local.ts`'s, which keeps nothing, as in `pnpm dev`.

const server = new URL('../../server/', import.meta.url).pathname
const built = new Map<string, string>()
const build = (entry: string) => {
  if (!built.has(entry))
    built.set(
      entry,
      buildSync({
        entryPoints: [entry],
        bundle: true,
        format: 'esm',
        write: false,
        target: 'es2024',
        loader: { '.sql': 'text' },
        // As Cloudflare's own build resolves a package: for workerd, with Node's modules there.
        platform: 'node',
        conditions: ['workerd', 'worker', 'browser'],
        mainFields: ['browser', 'module', 'main'],
        external: ['cloudflare:workers', 'node:*'],
      }).outputFiles[0]!.text,
    )
  return built.get(entry)!
}
const statements = readFileSync(server + 'd1/0001_accounts.sql', 'utf8')
  .split(';')
  .filter((s) => s.trim())
statements.push(...readFileSync(server + 'd1/0002_mofu_auth.sql', 'utf8').split('\n-- mofu:next\n'))

/** `entry` exports the example's actors, and `LocalStream`. Its address is given back, and how to stop it. */
export async function worker(
  entry = `${server}local.ts`,
  actors: Record<string, string> = {
    WORKSPACES: 'WorkspaceActor',
    PEOPLE: 'PersonActor',
    SESSIONS: 'Sessions',
    MEANING_INDEX: 'MeaningIndex',
  },
) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: build(entry),
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: Object.fromEntries(
        Object.entries(actors).map(([binding, className]) => [binding, { className, useSQLite: true }]),
      ),
      d1Databases: ['DB', 'SEARCH'],
      r2Buckets: ['FILES'],
      bindings: { SYNC_SECRET: crypto.randomUUID() + crypto.randomUUID(), AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID() },
      serviceBindings: { CHANGES: { name: kCurrentWorker, entrypoint: 'LocalStream' } },
    }),
  )
  const db = await mf.getD1Database('DB')
  for (const statement of statements) await db.prepare(statement).run()
  return { db, at: (await mf.ready).host, stop: () => mf.dispose() }
}
