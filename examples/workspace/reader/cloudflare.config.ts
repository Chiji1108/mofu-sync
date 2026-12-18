import { bindings, defineConfig, triggers } from 'cf/config'

// The reader of the stream, a Worker of its own on a timer (`server/reader.ts`). It writes the database the app's Worker
// searches, and asks the app's workspaces to tell everything again where it has missed some.
export default defineConfig({
  worker: {
    name: 'mofu-workspace-reader',
    entrypoint: '../server/reader.ts',
    compatibilityDate: '2026-12-01',
    // It answers no request, so it has no address of its own. What it logs is kept, for a run on a timer is seen by nobody.
    workersDev: false,
    observability: { enabled: true },
    env: {
      // A Worker's binding to a stream only writes: the reader has its address, and a token that may consume.
      CHANGES_URL: bindings.text(`https://${process.env.MOFU_WORKSPACE_STREAM ?? ''}.k2.cloudflarestorage.com`),
      CHANGES_TOKEN: bindings.secret(),
      SEARCH: bindings.d1({ name: 'mofu-workspace-search' }),
      DB: bindings.d1({ name: 'mofu-workspace' }),
      WORKSPACES: bindings.durableObject({ worker: 'mofu-workspace', exportName: 'WorkspaceActor' }),
    },
    triggers: [triggers.scheduled({ schedule: '* * * * *' })],
  },
})
