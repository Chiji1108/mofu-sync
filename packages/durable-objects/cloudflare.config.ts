import { bindings, defineConfig, exports } from 'cf/config'

// For measuring only, and deleted after: `pnpm measure:cloudflare`.
const name = 'mofu-measure'
const own = (exportName: string) => bindings.durableObject({ worker: name, exportName })
export default defineConfig({
  worker: {
    name,
    entrypoint: 'cloudflare/worker.ts',
    compatibilityDate: '2026-06-01',
    workersDev: true,
    env: { EPOCH: bindings.text('0'), KEY: bindings.secret(), WORKSPACES: own('WorkspaceActor'), PEOPLE: own('PersonActor'), WRONG: own('WrongActor') },
    exports: Object.fromEntries(['TestActor', 'WorkspaceActor', 'PersonActor', 'WrongActor'].map((c) => [c, exports.durableObject({ storage: 'sqlite' })])),
  },
})
