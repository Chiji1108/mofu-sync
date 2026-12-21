import { project } from '@mofu-sync/cli'
import schema from './mofu.schema.ts'

export default project({
  schema,
  manifests: '../sync',
  generate: {
    server: './schema.ts',
    typescript: '../web/src/sync.gen.ts',
    swift: '../ios/Sources/Workspace/Sync.gen.swift',
    kotlin: { file: '../android/src/main/kotlin/SyncGen.kt', package: 'dev.mofusync.example.workspace' },
    rust: '../desktop/src/sync_gen.rs',
  },
})
