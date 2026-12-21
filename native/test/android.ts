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
const compose = 'dev.mofusync.compose.test'
for (const name of [app, compose]) {
  if (adb('shell', 'pm', 'list', 'packages', name)) throw new Error('Use a fresh test emulator')
}
const project = resolve(import.meta.dirname, '../../examples/notes/android')
const ui = resolve(import.meta.dirname, '../compose')
for (const path of [project, ui]) {
  execFileSync('gradle', ['-p', path, 'assembleDebug', 'assembleDebugAndroidTest', '--console=plain'], { stdio: 'inherit' })
}
const host = await notes()
const port = 'tcp:' + new URL(host.server).port
const installed: string[] = []
let forwarded = false
try {
  adb('reverse', '--no-rebind', port, port)
  forwarded = true
  const install = (folder: string, name: string, apk: string) => {
    adb('install', '-t', resolve(folder, 'build/outputs/apk', apk))
    installed.push(name)
  }
  const run = (name: string, ...args: string[]) => {
    const result = adb('shell', 'am', 'instrument', '-w', ...args, name + '/androidx.test.runner.AndroidJUnitRunner')
    console.log(name, result)
    if (!/OK \([1-9]\d* tests?\)/.test(result)) process.exitCode = 1
  }
  install(project, app, 'debug/mofu-notes-debug.apk')
  install(project, app + '.test', 'androidTest/debug/mofu-notes-debug-androidTest.apk')
  run(app + '.test', '-e', 'server', host.server)
  install(ui, compose, 'androidTest/debug/mofu-compose-debug-androidTest.apk')
  run(compose)
} finally {
  try {
    for (const name of installed.reverse()) adb('uninstall', name)
  } finally {
    await host.close()
    if (forwarded) adb('reverse', '--remove', port)
  }
}
