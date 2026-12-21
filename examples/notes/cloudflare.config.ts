import { bindings, defineConfig, exports } from 'cf/config'

const name = process.env.MOFU_WORKER ?? 'mofu-notes'
export default defineConfig({
  worker: {
    name,
    entrypoint: './worker.ts',
    compatibilityDate: '2026-12-01',
    workersDev: true,
    exports: { Notebook: exports.durableObject({ storage: 'sqlite' }) },
    env: {
      DEMO_TOKEN: bindings.secret(),
      NOTEBOOKS: bindings.durableObject({ worker: name, exportName: 'Notebook' }),
    },
  },
})
