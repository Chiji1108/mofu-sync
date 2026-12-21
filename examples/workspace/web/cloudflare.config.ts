import { bindings, defineConfig, exports, triggers } from 'cf/config'

// The example app as one Worker: the page, and behind it the app's server with its actors. In development it is on one's own machine,
// where D1 and R2 are files; of K2, Workers AI and Vectorize there is nothing there, so the stream is `server/local.ts`'s and
// the search by meaning is left out.
const name = 'mofu-workspace'
const actor = (exportName: string) => bindings.durableObject({ worker: name, exportName })

export default defineConfig(({ mode }) => {
  const local = mode === 'development'
  return {
    worker: {
      name,
      entrypoint: local ? '../server/local.ts' : '../server/worker.ts',
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'], // Better Auth
      // Everything the server answers goes to it first. Any other address is the app's, and the app reads it.
      assets: {
        notFoundHandling: 'single-page-application',
        runWorkerFirst: [
          '/api/*',
          '/sync/*',
          '/workspaces',
          '/workspaces/*/members/*',
          '/workspaces/*/search',
          '/search',
          '/search/*',
        ],
      },
      exports: {
        WorkspaceActor: exports.durableObject({ storage: 'sqlite' }),
        Sessions: exports.durableObject({ storage: 'sqlite' }),
        PersonActor: exports.durableObject({ storage: 'sqlite' }),
        MeaningIndex: exports.durableObject({ storage: 'sqlite' }),
      },
      env: {
        WORKSPACES: actor('WorkspaceActor'),
        SESSIONS: actor('Sessions'),
        PEOPLE: actor('PersonActor'),
        MEANING_INDEX: actor('MeaningIndex'),
        // On one's own machine a database is found by an id, and any will do.
        DB: bindings.d1(local ? { id: '00000000-0000-4000-8000-000000000001' } : { name: 'mofu-workspace' }),
        SEARCH: bindings.d1(local ? { id: '00000000-0000-4000-8000-000000000002' } : { name: 'mofu-workspace-search' }),
        FILES: bindings.r2({ name: 'mofu-workspace-files' }),
        AUTH_SECRET: local ? bindings.text('workspace-development-only-better-auth-secret') : bindings.secret(),
        SYNC_SECRET: local ? bindings.text('workspace-development-only-mofu-sync-secret') : bindings.secret(),
        ...(local
          ? { CHANGES: bindings.worker({ worker: name, exportName: 'LocalStream' }) }
          : {
              CHANGES: bindings.k2({ id: process.env.MOFU_WORKSPACE_STREAM ?? '' }),
              AI: bindings.ai(),
              MEANING: bindings.vectorize({ name: 'mofu-workspace-meaning' }),
            }),
      },
      triggers: local ? [] : [triggers.scheduled({ schedule: '* * * * *' })],
    },
  }
})
