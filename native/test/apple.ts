// Build a signed simulator application with its embedded WidgetKit target.
// Launch on a dedicated simulator without touching an existing installation.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { notes } from './host.ts'

const [, , udid, built] = process.argv
if (!udid || !built) throw new Error('Pass the test simulator UUID and the built Notes.app path')
const sim = (args: string[], env = process.env) =>
  execFileSync(process.env.SIMCTL || 'xcrun', [...(!process.env.SIMCTL ? ['simctl'] : []), ...args], {
    env,
    encoding: 'utf8',
    timeout: 90_000,
  }).trim()
const app = 'dev.mofusync.demo.notes'
if (sim(['listapps', udid]).includes(app)) throw new Error('Use a clean simulator')
const host = await notes()
try {
  sim(['install', udid, built])
  sim(['launch', udid, app], { ...process.env, SIMCTL_CHILD_MOFU_TEST_SERVER: host.server })
  const result = resolve(sim(['get_app_container', udid, app, 'data']), 'Documents/result.txt')
  const deadline = Date.now() + 45_000
  while (!existsSync(result) && Date.now() < deadline) await pause(100)
  if (!existsSync(result)) throw new Error('The app did not complete. Check simulator logs.')
  const message = readFileSync(result, 'utf8')
  if (message !== 'OK') throw new Error(message)
  console.log('App Group, timeline query, widget intent and HTTP sync passed.')
} finally {
  await host.close()
  sim(['uninstall', udid, app])
}
