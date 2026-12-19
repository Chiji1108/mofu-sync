import { config } from '@mofu-sync/cli'
import { person, workspace } from './sync.ts'

// What `mofu generate` writes, and where. The files are committed.
export default config({
  definitions: [workspace, person],
  manifests: '../sync',
  generate: {
    typescript: '../web/src/sync.gen.ts',
    swift: '../ios/Sources/Workspace/Sync.gen.swift',
    kotlin: { file: '../android/src/main/kotlin/SyncGen.kt', package: 'dev.mofusync.example.workspace' },
    rust: '../desktop/src/sync_gen.rs',
  },
  migrations: ['../web/drizzle'],
})
