import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const clients = {
  swift: ['test', '--filter', 'extensionRoundTrip'],
  gradle: ['-p', 'native/kotlin', ':test', '--tests', 'dev.mofusync.ExtensionTest.extensionRoundTrip', '--console=plain'],
  cargo: ['test', '--manifest-path', 'native/Cargo.toml', '-p', 'mofu-sync', '--test', 'extensions', 'extension_round_trip'],
}

export async function run(program: keyof typeof clients, server: string, room: string, output?: string) {
  const child = spawn(program, clients[program], {
    stdio: 'inherit',
    env: { ...process.env, MOFU_TEST_FIELD: server, MOFU_INTEROP: room, MOFU_CONCURRENT: output },
    timeout: 300_000,
  })
  const [code] = await once(child, 'exit')
  assert.equal(code, 0, program + ' failed')
}
