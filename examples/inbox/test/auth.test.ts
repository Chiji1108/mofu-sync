import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { buildSync } from 'esbuild'
import { measure } from './network/suite.ts'

test('Better Auth binds private chat delivery, unread counts, polling and revocation to each login', async (t) => {
  const script = buildSync({
    entryPoints: [new URL('./network/worker.ts', import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    write: false,
    target: 'es2024',
    platform: 'node',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['browser', 'module', 'main'],
    external: ['cloudflare:workers', 'node:*'],
  }).outputFiles[0]!.text
  const probe = crypto.randomUUID()
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: {
        SESSIONS: { className: 'Sessions', useSQLite: true },
        USERS: { className: 'User', useSQLite: true },
        GROUPS: { className: 'Group', useSQLite: true },
      },
      d1Databases: ['DB'],
      bindings: {
        ISSUER: 'local-inbox',
        PROBE: probe,
        AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
        SYNC_SECRET: crypto.randomUUID() + crypto.randomUUID(),
      },
    }),
  )
  t.after(() => mf.dispose())
  const db = await mf.getD1Database('DB')
  const migration = (file: string) => readFileSync(new URL('../../workspace/server/d1/' + file, import.meta.url), 'utf8')
  for (const statement of migration('0001_accounts.sql')
    .split(';')
    .filter((s) => s.trim()))
    await db.prepare(statement).run()
  for (const statement of migration('0002_mofu_auth.sql').split('\n-- mofu:next\n')) await db.prepare(statement).run()
  t.diagnostic(JSON.stringify(await measure((await mf.ready).origin, probe, 8)))
})
