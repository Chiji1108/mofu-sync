import { config } from '@mofu-sync/cli'
import { list } from './server/sync.ts'

export default config({ definitions: [list], manifests: './sync', generate: { typescript: './src/sync.gen.ts' }, migrations: ['./drizzle'] })
