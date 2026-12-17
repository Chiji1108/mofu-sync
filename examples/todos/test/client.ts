import { mofu as proposed } from '../../workspace/web/test/instead/client.ts'

/** The app's server is here. */
export const mofu = (options: Parameters<typeof proposed>[0]) => proposed({ ...options, server: `ws://${location.host}/server/sync` })
