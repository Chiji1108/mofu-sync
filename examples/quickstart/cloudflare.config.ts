import { bindings, defineConfig, exports } from 'cf/config'

// One Worker: the page, and behind it the list's actors. `pnpm dev` runs it on this machine, with no Cloudflare account.
const name = 'mofu-quickstart'

export default defineConfig({
  worker: {
    name,
    entrypoint: './server/worker.ts',
    compatibilityDate: '2026-12-01',
    // What begins with /sync is the server's. Everything else is the page.
    assets: { notFoundHandling: 'single-page-application', runWorkerFirst: ['/sync/*'] },
    exports: { ListActor: exports.durableObject({ storage: 'sqlite' }) },
    env: { LISTS: bindings.durableObject({ worker: name, exportName: 'ListActor' }) },
  },
})
