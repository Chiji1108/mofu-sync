// Explicit opt-in smoke test. Uses a fresh, authenticated Worker, sends
// synthetic data only, and removes its deployment and DO namespace.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { open, notes, queries } from '../../examples/notes/generated/mofu.ts'
import { sqlite } from '../../packages/orm/src/node.ts'

if (!process.argv.includes('--deploy')) throw new Error('Pass --deploy to create a temporary Cloudflare Worker using cf auth.')
const root = resolve(import.meta.dirname, '../..')
const cwd = resolve(root, 'examples/notes')
const name = 'mofu-sdk-smoke-' + randomBytes(10).toString('hex')
const token = randomBytes(32).toString('hex')
const redact = (s: string) => s.replaceAll(token, '[redacted]').replaceAll(/\b[0-9a-f]{32}\b/gi, '[id]')
function cf(...args: string[]) {
  const result = spawnSync('pnpm', ['exec', 'cf', ...args], {
    env: { ...process.env, MOFU_WORKER: name, NO_COLOR: '1' },
    encoding: 'utf8',
    cwd,
    timeout: 120_000,
  })
  if (result.error) throw result.error
  return { ok: result.status === 0, log: redact(result.stdout + result.stderr) }
}
function command(...args: string[]) {
  const r = cf(...args)
  if (!r.ok) throw new Error(r.log.slice(-1300))
  return r.log
}
function missing() {
  const result = cf('workers', 'get', name)
  if (result.ok) return false
  if (!result.log.includes('[10007]')) throw new Error('Could not check test Worker. ' + result.log.slice(-500))
  return true
}
async function waitForRoute(server: string, signal: AbortSignal) {
  // A fresh workers.dev route can return 404 (1042) for up to two minutes.
  // https://developers.cloudflare.com/workers/observability/errors/
  // A single 401 can come from one ready edge while other clients still
  // reach an old route. Keep this wait out of normal SDK sync requests.
  const started = performance.now()
  const rollout = started + 120_000
  const deadline = rollout + 15_000
  let previous: number | undefined
  for (;;) {
    const status = await fetch(server + '/notebook/test', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    }).then(
      async r => {
        await r.body?.cancel()
        return r.status
      },
      () => 0,
    )
    signal.throwIfAborted()
    if (status === 401) {
      const remaining = rollout - performance.now()
      if (remaining <= 0) break
      console.log('Worker answered. Allowing ' + Math.ceil(remaining / 1000) + 's for workers.dev routing across clients.')
      await delay(remaining, undefined, { signal })
      continue
    }
    if (status && status !== 404 && status !== 429 && status < 500)
      throw new Error('Expected an unauthenticated request to return 401. HTTP ' + status)
    const remaining = deadline - performance.now()
    const outcome = status ? 'HTTP ' + status : 'network unavailable'
    if (remaining <= 0) throw new Error('Worker did not become ready. Last response was ' + outcome)
    if (previous !== status) console.log('Waiting for the new Worker route (' + outcome + ').')
    previous = status
    await delay(Math.min(3000, remaining), undefined, { signal })
  }
  console.log('Unauthenticated requests rejected after ' + Math.round((performance.now() - started) / 1000) + 's.')
}

async function check(server: string) {
  const stop = new AbortController()
  const cancel = () => stop.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    await waitForRoute(server, stop.signal)
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
  const room = crypto.randomUUID()
  for (const first of [true, false]) {
    const database = sqlite()
    const db = await open({ database, identity: 'demo', server, token: async () => token, pollInterval: false })
    try {
      const home = db.notebook(room)
      if (first) {
        await home.insert(notes, { id: 'one', title: 'Draft', draft: 'Private', views: 2 })
        const saved = await home.upsert(notes, { id: 'one', title: 'Cloudflare' })
        assert.equal(saved.draft, 'Private')
        const marked = await queries.markNotes(home, { ids: ['one'], starred: true })
        assert.deepEqual(marked, [{ id: 'one', starred: true }])
        assert.equal((await home.delivery().get()).needsSync, true)
      }
      const sync = () => home.sync({ signal: AbortSignal.timeout(25_000) })
      if (!first) {
        await db.sql('CREATE UNIQUE INDEX one_title ON notes(title)')
        await db.insert(notes, { id: 'local', title: 'Cloudflare', draft: 'untouched' })
        await assert.rejects(sync(), { reason: 'localConflict' })
        assert.equal(await home.find(notes, 'one'), undefined)
        assert.equal((await db.find(notes, 'local'))?.draft, 'untouched')
        await db.byKey(notes, 'local').update({ title: 'Personal' })
      }
      await sync()
      const copy = await home.find(notes, 'one')
      assert.equal(copy?.title, 'Cloudflare')
      assert.equal(copy?.views, 2)
      assert.equal(copy?.starred, true)
      assert.equal(copy?.draft, first ? 'Private' : null)
      assert.equal(await home.from(notes).where(notes.search('Private')).count(), first ? 1 : 0)
      const { value } = await home.profile(reader => queries.viewBuckets.read(reader, { through: 2 }))
      assert.deepEqual(value.map(row => row.total), [0, 0, 1])
      assert.equal((await home.delivery().get()).needsSync, false)
      if (!first) {
        // A server rejection can leave the actor version unchanged.
        await home.byKey(notes, 'one').update({ title: ' ' })
        await sync()
        const delivery = await home.delivery().get()
        assert.equal(delivery.failures, 1)
        assert.equal(delivery.needsSync, false)
        assert.equal((await home.find(notes, 'one'))?.title, 'Cloudflare')
      }
    } finally {
      db.close()
      await database.close()
    }
  }
  console.log('TypeScript HTTPS round trip passed.')
  const env = {
    ...process.env,
    MOFU_TEST_SERVER: server,
    MOFU_TEST_TOKEN: token,
    MOFU_TEST_REPORTS: resolve(folder, 'gradle'),
  }
  function run(command: string, args: string[], extra: Record<string, string> = {}) {
    const r = spawnSync(command, args, {
      cwd: root,
      env: { ...env, ...extra },
      encoding: 'utf8',
      timeout: 240_000,
      maxBuffer: 20_000_000,
    })
    if (r.error) throw r.error
    const lines = redact(r.stdout + '\n' + r.stderr).split('\n')
    if (r.status !== 0)
      throw new Error(
        command +
          ' failed\n' +
          lines
            .filter((l) => !l.includes('SKIPPED') && l.match(/fail|error|issue|exception|panicked/i))
            .slice(-25)
            .map((l) => l.slice(0, 280))
            .join('\n'),
      )
    // The testing frameworks can exit successfully when no matching case ran.
    if (command === 'gradle') assert.ok(lines.some((line) => line.includes('SyncTest > httpOnly PASSED')))
    if (command === 'cargo') {
      for (const name of rustTests) assert.ok(lines.some(line => line.includes(name + ' ... ok')), 'Missing Rust test ' + name)
    }
    if (command === 'swift') {
      for (const name of swiftTests)
        assert.ok(
          lines.some((line) => line.includes(name + '() passed')),
          'Missing Swift test ' + name,
        )
    }
    console.log(
      command + ' passed.',
      lines.filter((l) => l.match(/Test run with|test result:|SyncTest > .*PASSED|TEST SUCCEEDED/)).join(' '),
    )
  }
  const swiftTests = ['httpOnly', 'widgetReopensOfflineQueue', 'partitions', 'restoredReplica', 'localConstraintStopsSyncUntilRepaired']
  const rustTests = ['http_only', 'local_constraint_stops_sync_until_repaired']
  run('swift', ['test', '--filter', swiftTests.join('|')])
  run('gradle', ['-p', 'native/kotlin', ':test', '--tests', 'dev.mofusync.SyncTest', '--console=plain'])
  if (process.argv.includes('--repeat-http')) {
    for (let i = 0; i < 4; i++)
      run('gradle', ['-p', 'native/kotlin', ':test', '--rerun', '--tests', 'dev.mofusync.SyncTest.httpOnly', '--console=plain'])
  }
  run('cargo', ['test', '--manifest-path', 'native/Cargo.toml', '-p', 'mofu-sync', '--test', 'smoke', '--', ...rustTests])
  if (process.env.MOFU_WATCH_UDID) {
    const results = resolve(folder, 'watch.xcresult')
    run(
      'xcodebuild',
      [
        'test',
        '-quiet',
        '-scheme',
        'MofuSync-Package',
        '-destination',
        'id=' + process.env.MOFU_WATCH_UDID,
        '-parallel-testing-enabled',
        'NO',
        '-derivedDataPath',
        resolve(folder, 'watch'),
        '-resultBundlePath',
        results,
      ],
      {
        TEST_RUNNER_MOFU_TEST_SERVER: server,
        TEST_RUNNER_MOFU_TEST_TOKEN: token,
      },
    )
    type Test = { name: string; nodeType: string; result: string; children?: Test[] }
    const log = execFileSync('xcrun', ['xcresulttool', 'get', 'test-results', 'tests', '--path', results], {
      encoding: 'utf8',
    })
    const summary: { devices: { deviceId: string; platform: string }[]; testNodes: Test[] } = JSON.parse(log)
    assert.ok(summary.devices.some((d) => d.deviceId === process.env.MOFU_WATCH_UDID && d.platform === 'watchOS Simulator'))
    const passed = new Set<string>()
    function visit(node: Test) {
      if (node.nodeType === 'Test Case' && node.result === 'Passed') passed.add(node.name)
      node.children?.forEach(visit)
    }
    summary.testNodes.forEach(visit)
    for (const name of [...swiftTests, 'notebookWalkthrough', 'flushWithoutOpeningScreens'])
      assert.ok(passed.has(name + '()'), 'Missing watchOS test ' + name)
    console.log('watchOS HTTPS, offline queue, local conflicts, backup recovery, partial sync and pending write flush passed.')
  }
}
const folder = mkdtempSync(resolve(tmpdir(), 'mofu-https-'))
let deploying = false
try {
  const secrets = resolve(folder, 'secrets.json')
  writeFileSync(secrets, JSON.stringify({ DEMO_TOKEN: token }), { mode: 0o600 })
  command('deploy', '--dry-run')
  const config = JSON.parse(readFileSync(resolve(cwd, '.cloudflare/output/v1/workers/default/worker.config.json'), 'utf8'))
  assert.equal(config.name, name)
  assert.equal(config.env.NOTEBOOKS.worker, name)
  assert.equal(config.env.DEMO_TOKEN.type, 'secret')
  assert.ok(missing(), 'Refusing to replace a Worker')
  deploying = true
  const output = command('deploy', '--prebuilt', '--secrets-file', secrets)
  const origin = new RegExp('https://' + name + '[.][a-z0-9-]+[.]workers[.]dev', 'i').exec(output)?.[0]
  if (!origin) throw new Error('Could not find the new Worker URL. ' + output.slice(-500))
  console.log('Temporary test Worker deployed.')
  await check(origin + '/sync')
} finally {
  rmSync(folder, { recursive: true, force: true })
  if (deploying) {
    try {
      if (!missing()) command('workers', 'delete', name, '--force')
      assert.ok(missing())
      console.log('Temporary Worker deleted and absence confirmed.')
    } catch (error) {
      console.error('Check cleanup of ' + name)
      throw error
    }
  }
}
