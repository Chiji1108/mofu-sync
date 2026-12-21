import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { build, preview } from 'vite'
import { inChrome } from '../../../../packages/browser/test/chrome.ts'
import { inSafari } from '../../../../packages/browser/test/safari.ts'

const create = resolve(import.meta.dirname, '../../../../packages/cli/starter/create.ts')
for (const ui of ['react', 'vue', 'svelte', 'solid']) {
  test(ui + ' previews an imported database without shipping its data', async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mofu-viewer-')))
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
    const root = join(dir, 'test app')
    const path = join(dir, 'source data.sqlite')
    using db = new DatabaseSync(path)
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE authors(id INTEGER PRIMARY KEY, portrait BLOB);
      CREATE TABLE books(id INTEGER PRIMARY KEY, title TEXT, author INTEGER REFERENCES authors);
      INSERT INTO authors VALUES(1, X'00ff01');
      WITH RECURSIVE n(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM n WHERE id<21)
        INSERT INTO books SELECT id, 'private-copy', 1 FROM n`)
    execFileSync(process.execPath, [create, root, '--ui', ui, '--from', path, ...(ui === 'react' ? ['--native'] : [])], { cwd: dir, timeout: 60_000 })
    assert.ok(!existsSync(join(root, 'tasks.ts')))
    const file = join(dir, 'backup.sqlite')
    execFileSync('pnpm', ['exec', 'mofu', 'backup', '--from', path, '--out', file], { cwd: root })
    const config = { root, logLevel: 'error' as const }
    const output = await build(config)
    for (const bundle of Array.isArray(output) ? output : [output]) {
      if (!('output' in bundle)) throw new Error('Expected client assets')
      for (const asset of bundle.output) {
        const content = asset.type === 'chunk' ? asset.code : asset.source
        assert.ok(!Buffer.from(content).includes('private-copy'))
      }
    }
    // Only the test frame receives the synthetic fixture after the build.
    const page = readFileSync(join(import.meta.dirname, 'import.html'), 'utf8')
    writeFileSync(join(root, 'dist/import.html'), page.replace('__FIXTURE__', readFileSync(file).toString('base64')))
    const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
    try {
      const url = server.resolvedUrls!.local[0] + 'import.html'
      assert.match(await inChrome(url, join(dir, 'browser')), /all passed$/)
      await inSafari(t, url)
    } finally {
      await server.close()
    }
  })
}
