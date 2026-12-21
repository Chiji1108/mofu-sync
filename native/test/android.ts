// Run only on the named emulator. Never replace an existing installation.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { notes } from './host.ts'

const serial = process.argv[2]
if (!serial?.startsWith('emulator-')) throw new Error('Pass the serial of a clean emulator like emulator-5554')
const path = process.env.ANDROID_HOME ? resolve(process.env.ANDROID_HOME, 'platform-tools/adb') : 'adb'
const adb = (...args: string[]) => execFileSync(path, ['-s', serial, ...args], { encoding: 'utf8', timeout: 90_000 }).trim()
if (adb('shell', 'getprop', 'ro.kernel.qemu') !== '1') throw new Error('Use an Android emulator')
const app = 'dev.mofusync.notes.app.debug'
if (adb('shell', 'pm', 'list', 'packages', app)) throw new Error('Use a fresh test emulator')
const project = resolve(import.meta.dirname, '../../examples/notes/android')
execFileSync('gradle', ['-p', project, 'assembleDebug', 'assembleDebugAndroidTest', '--console=plain'], { stdio: 'inherit' })
const host = await notes()
const port = 'tcp:' + new URL(host.server).port
const installed: string[] = []
try {
  adb('reverse', '--no-rebind', port, port)
  const install = (name: string, apk: string) => {
    adb('install', '-t', resolve(project, 'build/outputs/apk', apk))
    installed.push(name)
  }
  install(app, 'debug/mofu-notes-debug.apk')
  install(app + '.test', 'androidTest/debug/mofu-notes-debug-androidTest.apk')
  const result = adb(
    'shell',
    'am',
    'instrument',
    '-w',
    '-e',
    'server',
    host.server,
    app + '.test/androidx.test.runner.AndroidJUnitRunner',
  )
  console.log(result)
  if (!result.includes('OK (1 test)')) process.exitCode = 1
} finally {
  for (const name of installed.reverse()) adb('uninstall', name)
  adb('reverse', '--remove', port)
  await host.close()
}
