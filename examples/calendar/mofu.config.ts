import { project } from '@mofu-sync/cli'
import schema from './mofu.schema.ts'

export default project({
  schema,
  queries: './queries',
  generate: {
    server: './generated/server.ts',
    typescript: './generated/mofu.ts',
    swift: './generated/Mofu.gen.swift',
    kotlin: { file: './generated/Mofu.kt', package: 'dev.mofusync.calendar' },
    rust: './generated/mofu.rs',
  },
})
