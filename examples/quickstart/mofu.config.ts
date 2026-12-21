import { project } from '@mofu-sync/cli'
import schema from './mofu.schema.ts'

export default project({
  schema,
  generate: { typescript: './src/sync.gen.ts', server: './server/schema.ts' },
})
