import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseEnv } from 'node:util'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const starter = join(import.meta.dirname, '../../cli/starter')

test('build a standalone private Worker from real actors and run its production bundle', { timeout: 120_000 }, async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'mofu-private-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 4 }))
  const dir = join(tmp, 'My app')
  const env = { ...process.env, CF_SEND_TELEMETRY: 'false' }
  execFileSync(process.execPath, [join(starter, 'create.ts'), dir], { cwd: tmp, env })
  const read = (path: string) => readFileSync(join(dir, path), 'utf8')
  const write = (path: string, text: string) => writeFileSync(join(dir, path), text)
  const run = (...args: string[]) => execFileSync('pnpm', args, { cwd: dir, env, encoding: 'utf8' })
  const mofu = (...args: string[]) => run('exec', 'mofu', ...args)
  const worker = (...args: string[]) => run('--dir', 'worker', ...args)
  mofu('add', 'spatial', 'escrow')
  write('mofu.schema.ts', read('mofu.schema.ts')
    .replace('boolean, integer', 'attachment, boolean, integer')
    .replace("key: 'id'", "key: 'id', sync: 'list'")
    .replace('export default schema({', `import { point } from '@mofu-sync/spatial'
import { escrow } from '@mofu-sync/escrow'

export default schema({
  stock: table({ id: text(), quantity: escrow() }, { key: 'id', sync: 'inventory' }),
  places: table({ id: text(), place: point({ nullable: true }), picture: attachment() },
    { key: 'id', sync: 'group' }),`))
  write('mofu.config.ts', read('mofu.config.ts').replace('generate: {', "generate: {\n    server: './generated/server.ts',"))
  mofu('migrate', '--name', 'share')
  const flags = ['worker', '--name', 'private-actor-test']
  assert.match(mofu(...flags, '--dry-run'), /GroupActor/)
  assert.ok(!existsSync(join(dir, 'worker')))
  assert.match(mofu(...flags), /stock is server-only/)
  const policy = read('worker/worker.ts')
  assert.match(policy, /\["stock"\]: 'server'/)
  assert.match(policy, /bucket: this.env.FILES/)
  write('worker/worker.ts', policy + '// Keep local policies.\n')
  assert.match(mofu(...flags, '--dry-run'), /GroupActor/)
  assert.equal(spawnSync('pnpm', ['exec', 'mofu', ...flags], { cwd: dir, env }).status, 2)
  assert.equal(read('worker/worker.ts'), policy + '// Keep local policies.\n')

  worker('install', '--prefer-offline', '--ignore-scripts', '--no-frozen-lockfile')
  worker('exec', 'node', 'key.ts', 'local')
  worker('key')
  const token = parseEnv(read('worker/.env.local')).MOFU_TOKEN
  const cloud = JSON.parse(read('worker/.env.cloud.json')).MOFU_TOKEN
  assert.ok(token && token !== cloud && cloud.length === 64)
  for (const file of ['.env.local', '.env.cloud.json']) {
    if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'worker', file)).mode & 0o777, 0o600)
  }
  worker('exec', 'node', 'key.ts', 'local')
  assert.ok(parseEnv(read('worker/.env.local')).MOFU_TOKEN === token)
  write('worker/worker.ts', policy.replace(/^\s*\["list"\]: env\.ACTOR_LIST,$/m, ''))
  const missing = spawnSync('pnpm', ['--dir', 'worker', 'check'], { cwd: dir, encoding: 'utf8', env })
  assert.notEqual(missing.status, 0)
  assert.match(missing.stdout + missing.stderr, /list.*missing/)
  write('worker/worker.ts', policy)
  worker('check')
  worker('exec', 'vite', 'build')
  const output = 'worker/.cloudflare/output/v1/workers/default/'
  const script = read(output + 'bundle/index.js')
  const config = JSON.parse(read(output + 'worker.config.json'))
  assert.equal(config.env.MOFU_TOKEN.type, 'secret')
  assert.ok(![token, cloud].some(value => script.includes(value) || JSON.stringify(config).includes(value)))
  const options = convertV4MiniflareOptions({
    script, modules: true, compatibilityDate: config.compatibilityDate,
    host: '127.0.0.1', port: 0, cf: false, bindings: { MOFU_TOKEN: token },
    durableObjects: Object.fromEntries(['ACTOR_LIST', 'ACTOR_INVENTORY', 'ACTOR_GROUP'].map(binding =>
      [binding, { className: config.env[binding].exportName, useSQLite: true }])),
    r2Buckets: ['FILES'],
  })
  const mf = new Miniflare({ ...options, enableDevRegistry: false, logRequests: false, telemetry: { enabled: false } })
  try {
    const url = await mf.ready
    for (const actor of ['list', 'group', 'inventory']) {
      for (const key of ['', cloud]) {
        const response = await fetch(new URL('/sync/' + actor + '/test', url), {
          method: 'POST', headers: key ? { authorization: 'Bearer ' + key } : {},
        })
        assert.equal(response.status, 401)
        await response.body?.cancel()
      }
    }
    const example = readFileSync(join(starter, 'roundtrip.ts'), 'utf8')
    write('roundtrip.ts', example.replace('127.0.0.1:8787', url.host))
    run('check')
    assert.match(run('exec', 'node', 'roundtrip.ts'), /Both devices have the completed task/)
  } finally {
    await mf.dispose()
  }
})
