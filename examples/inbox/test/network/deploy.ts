// Opt in explicitly. Provision an isolated Worker and D1 database, exercise
// both, then remove only the resources created by this run.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { measure } from './suite.ts'

if (!process.argv.includes('--deploy')) throw new Error('Pass --deploy to run the disposable Worker and D1 benchmark.')
const cwd = resolve(import.meta.dirname, '../..')
const folder = mkdtempSync(resolve(tmpdir(), 'mofu-bench-'))
const secret = () => randomBytes(32).toString('hex')
const keys = { PROBE: secret(), AUTH_SECRET: secret(), SYNC_SECRET: secret() }
const name = 'mofu-inbox-bench-' + randomBytes(10).toString('hex')
const secrets = resolve(folder, 'secrets.json')
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/
const redact = (log: string) =>
  Object.values(keys)
    .reduce((s, v) => s.replaceAll(v, '[secret]'), log)
    .replaceAll(/[a-f\d]{32,}/gi, '[id]')
let database: string | undefined
let provisioned = false
let deploying = false
function invoke(...args: string[]) {
  const result = spawnSync('pnpm', ['exec', 'cf', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env,
      NO_COLOR: '1',
      CI: '1',
      MOFU_INBOX_BENCH: name,
      MOFU_INBOX_D1: database ?? '00000000-0000-4000-8000-000000000001',
    },
  })
  if (result.error) throw result.error
  return { ok: result.status === 0, text: result.stdout, log: redact(result.stdout + result.stderr) }
}

function command(...args: string[]) {
  const result = invoke(...args)
  if (!result.ok) throw new Error(result.log.slice(-1100))
  return result
}
function workerMissing() {
  const result = invoke('workers', 'get', name)
  if (result.ok) return false
  if (!result.log.includes('[10007]')) throw new Error('Could not establish Worker ownership. ' + result.log.slice(-300))
  return true
}
function findDatabase() {
  const { text } = command('d1', 'list', '--name', name, '--fields', 'name', '--fields', 'uuid')
  const rows = (JSON.parse(text) as { name: string; uuid: string }[]).filter((row) => row.name === name)
  assert.ok(rows.length <= 1)
  if (rows[0]) assert.match(rows[0].uuid, uuid)
  return rows[0]?.uuid
}
function build(id: string) {
  command('deploy', '--dry-run')
  const cfg = JSON.parse(readFileSync(resolve(cwd, '.cloudflare/output/v1/workers/default/worker.config.json'), 'utf8'))
  assert.equal(cfg.name, name)
  assert.equal(cfg.env.DB.id, id)
  for (const key of ['GROUPS', 'USERS', 'SESSIONS']) assert.equal(cfg.env[key].worker, name)
  for (const key of Object.keys(keys)) assert.equal(cfg.env[key].type, 'secret')
  assert.deepEqual(cfg.triggers, [])
}

async function remove(what: string, operation: () => void) {
  for (let i = 0; ; i++) {
    try {
      operation()
      console.log(what + ' absence confirmed.')
      return
    } catch (error) {
      if (i === 3) {
        console.error('Check cleanup of ' + what + ' ' + name)
        throw error
      }
      await delay(1500 * (i + 1))
    }
  }
}
try {
  writeFileSync(secrets, JSON.stringify(keys), { mode: 0o600 })
  build('00000000-0000-4000-8000-000000000001')
  assert.ok(workerMissing() && !findDatabase(), 'Refusing to replace an existing resource')
  console.log('Isolated benchmark ' + name)
  const created = command('d1', 'create', '--name', name)
  provisioned = true
  const row = JSON.parse(created.text) as { name: string; uuid: string }
  assert.equal(row.name, name)
  assert.match(row.uuid, uuid)
  database = row.uuid
  console.log('Disposable D1 created.')
  assert.equal(findDatabase(), database)
  command('d1', 'migrations', 'apply', database, '--dir', resolve(cwd, '../workspace/server/d1'))
  build(database)
  assert.ok(workerMissing())
  deploying = true
  const output = command('deploy', '--prebuilt', '--secrets-file', secrets)
  const origin = new RegExp('https://' + name + '[.][a-z0-9-]+[.]workers[.]dev', 'i').exec(output.log)?.[0]
  assert.ok(origin, 'Worker URL not found')
  for (let i = 0; ; i++) {
    const result = await fetch(origin + '/ready', {
      headers: { 'x-mofu-probe': keys.PROBE },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    }).then(
      (r) => r.status,
      () => 0,
    )
    if (result === 204) break
    if (i === 20) throw new Error('Worker not ready. HTTP ' + result)
    await delay(1500)
  }
  console.log('Temporary authenticated Worker ready.')
  console.log(JSON.stringify(await measure(origin, keys.PROBE)))
  console.log('Inbox delivery, read marker, profile change, two-socket revocation and other session passed.')
} finally {
  rmSync(folder, { recursive: true, force: true })
  try {
    if (deploying)
      await remove('Worker', () => {
        if (!workerMissing()) command('workers', 'delete', name, '--force')
        assert.ok(workerMissing())
      })
  } finally {
    if (provisioned)
      await remove('D1', () => {
        const current = findDatabase()
        if (current) {
          if (database) assert.equal(current, database)
          command('d1', 'delete', current, '--force')
        }
        assert.equal(findDatabase(), undefined)
      })
  }
}
