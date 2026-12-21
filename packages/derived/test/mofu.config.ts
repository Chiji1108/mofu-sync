import { project } from '@mofu-sync/cli'
import schema from './mofu.schema.ts'
export default project({ schema, generate: { server: './generated.ts' } })
