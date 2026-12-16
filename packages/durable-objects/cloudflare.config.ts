import { bindings, defineConfig, exports } from 'cf/config'

// For measuring only, and deleted after: `pnpm measure:cloudflare`.
export default defineConfig({
  worker: {
    name: 'mofu-sync-measure',
    entrypoint: 'cloudflare/worker.ts',
    compatibilityDate: '2026-06-01',
    workersDev: true,
    env: { EPOCH: bindings.text('0'), KEY: bindings.secret() },
    exports: { TestActor: exports.durableObject({ storage: 'sqlite' }) },
  },
})
