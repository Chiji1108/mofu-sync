// Run a native test process with the generated example actor, not a mock.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { notes } from './host.ts'

const [program, ...args] = process.argv.slice(2)
if (!program) throw new Error('Pass the test command, for example swift test')
const host = await notes()
const field = await notes(true).catch(async (error) => {
  await host.close()
  throw error
})
try {
  const env = {
    ...process.env,
    MOFU_TEST_SERVER: host.server,
    MOFU_RETRY_SERVER: host.server + '/retry',
    MOFU_TEST_FIELD: field.server,
  }
  const child = spawn(program, args, { env, stdio: 'inherit' })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal))
  const [code] = await once(child, 'exit')
  process.exitCode = code ?? 1
} finally {
  await Promise.all([host.close(), field.close()])
}
