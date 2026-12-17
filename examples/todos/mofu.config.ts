import { config } from '@mofu-sync/cli'
import { person } from './server/sync.ts'

export default config({ definitions: [person], manifests: './sync', generate: { typescript: './web/sync.gen.ts' }, migrations: ['./web/drizzle'] })
