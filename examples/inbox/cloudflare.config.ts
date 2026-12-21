import { bindings, defineConfig, exports, triggers } from 'cf/config'

const benchmark = process.env.MOFU_INBOX_BENCH
const name = benchmark ?? 'mofu-inbox'
const databaseID = process.env.MOFU_INBOX_D1
if (benchmark && (!/^mofu-inbox-bench-[a-f0-9]{20}$/.test(benchmark) || !databaseID)) {
  throw new Error('Use the isolated inbox test runner to provision a temporary Worker.')
}
const actor = (exportName: string) => bindings.durableObject({ worker: name, exportName })
export default defineConfig({
  worker: {
    name,
    entrypoint: benchmark ? './test/network/worker.ts' : './worker.ts',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    workersDev: true,
    exports: {
      Group: exports.durableObject({ storage: 'sqlite' }),
      User: exports.durableObject({ storage: 'sqlite' }),
      Sessions: exports.durableObject({ storage: 'sqlite' }),
    },
    env: {
      GROUPS: actor('Group'),
      USERS: actor('User'),
      SESSIONS: actor('Sessions'),
      DB: bindings.d1(databaseID ? { id: databaseID } : { name: 'mofu-inbox' }),
      ISSUER: bindings.text(name),
      AUTH_SECRET: bindings.secret(),
      SYNC_SECRET: bindings.secret(),
      ...(benchmark && { PROBE: bindings.secret() }),
    },
    triggers: benchmark ? [] : [triggers.scheduled({ schedule: '* * * * *' })],
  },
})
