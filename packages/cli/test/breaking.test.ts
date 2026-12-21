import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

// `mofu breaking`, run as a person runs it: in a repository of git that holds the manifests of an earlier commit.

const bin = new URL('../src/bin.ts', import.meta.url).pathname
const column = (name: string, nullable = false) => ({ name, type: 'text', nullable, representation: 'value' })
const config = (
  columns: object[],
  more: object[] = [],
) => `export default { manifests: 'sync', generate: {}, schema:{version:1,tables:[
  ...[{name:"lines",columns:${JSON.stringify(columns)}},...${JSON.stringify(more)}].map(t=>({
    name:t.name,key:["id"],indexes:[],sync:{actor:'room'},
    columns:[...t.columns,{name:'room',nullable:true}].map(({name,nullable})=>({name,kind:"text",nullable,local:false}))
  })),
  {name:"preferences",key:["id"],indexes:[],sync:{actor:'person'},columns:[
    {name:"id",kind:"text",nullable:false,local:false},{name:"person",kind:"text",nullable:true,local:false}
  ]}
]} }\n`

test('what an app built at another commit could not live with is said, and where there is nothing it can go on', (t) => {
  const folder = mkdtempSync(`${tmpdir()}/mofu-breaking-`)
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', ...args], {
      cwd: folder,
      encoding: 'utf8',
    })
  const mofu = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [bin, ...args], { cwd: folder, encoding: 'utf8' })
    return { status, said: `${stdout}${stderr}`.trim() }
  }
  const write = (columns: object[], more: object[] = []) => writeFileSync(`${folder}/mofu.config.ts`, config(columns, more))
  git('init', '-q')

  // The first commit has the room's manifest, and none for a person.
  write([column('id'), column('body')])
  assert.equal(mofu('migrate', '--name', 'initial').status, 0)
  writeFileSync(folder + '/sync/dependencies.json', '{}')
  writeFileSync(folder + '/sync/queries.ir.json', '{"generator":"mofu","version":1,"queries":[]}')
  rmSync(`${folder}/sync/person.json`)
  git('add', '-A')
  git('commit', '-q', '-m', 'one')
  const one = git('rev-parse', 'HEAD').trim()

  // A table and a column that may be null are only added.
  write(
    [column('id'), column('body'), column('note', true)],
    [{ name: 'marks', key: ['id'], paged: false, columns: [column('id')] }],
  )
  const fine = mofu('breaking', '--against', 'HEAD')
  // In a pipe, as here, it is the words alone: nothing that colours them.
  assert.deepEqual(
    [fine.status, fine.said.split('\n')],
    [
      0,
      [
        '✓ room',
        '+ person: new since HEAD',
        '',
        'An app built at HEAD can go on.',
        'The server takes it where its manifests are in `alsoAccept`.',
      ],
    ],
  )

  // A column that is gone, and one that must be there, are not. Nothing in the folder is changed by asking.
  write([column('id'), column('title')])
  const not = mofu('breaking', '--against', 'HEAD')
  assert.equal(not.status, 1)
  assert.deepEqual(not.said.split('\n').slice(0, 6), [
    '✗ room',
    '    "lines"."body" is synced no more',
    '    "lines"."title" is new and may not be null: an older app makes rows without it',
    '+ person: new since HEAD',
    '',
    'An app built at HEAD could not go on with these definitions.',
  ])
  assert.equal(git('status', '--short').trim(), 'M mofu.config.ts')

  // A sync actor that is gone, or has another name, was some app's: its manifest is at the older commit, and is asked about.
  writeFileSync(`${folder}/mofu.config.ts`, config([column('id'), column('body')]).replaceAll("'room'", "'hall'"))
  const renamed = mofu('breaking', '--against', 'HEAD')
  assert.deepEqual(
    [renamed.status, renamed.said.split('\n').slice(0, 3)],
    [1, ['✗ room', '    there is no such sync actor any more', '+ hall: new since HEAD']],
  )

  // What cannot be read is not taken for nothing having been there: a manifest that is not JSON, one that is not a manifest,
  // a commit with no manifest at all, and one git does not know. Each ends with 2, as a question asked wrongly does.
  write([column('id'), column('body')])
  writeFileSync(`${folder}/sync/room.json`, '{ "actor": "room", "tables": [')
  git('commit', '-q', '-am', 'torn')
  const torn = mofu('breaking', '--against', 'HEAD')
  assert.equal(torn.status, 2)
  assert.match(torn.said, /^✗ sync\/room\.json at HEAD: Unexpected end of JSON input/)
  // One that lacks what a manifest must say is not compared as if it said it: a column with no `nullable` would be taken for one that may not be null.
  const whole = { actor: 'room', tables: [{ name: 'lines', key: ['id'], paged: false, columns: [column('id'), column('body')] }] }
  const lines = whole.tables[0]!
  for (const [held, why] of [
    [{ actor: 'room' }, 'it has no "tables", or not one of its type'],
    [
      { ...whole, tables: [{ ...lines, columns: [column('id'), { name: 'body', type: 'text', representation: 'value' }] }] },
      'column 1 of "lines" has no "nullable", or not one of its type',
    ],
    [{ ...whole, tables: [{ ...lines, columns: [column('id'), null] }] }, 'column 1 of "lines" is not an object'],
    [
      { ...whole, tables: [{ ...lines, columns: [column('id'), { ...column('body'), type: 'json' }] }] },
      'column 1 of "lines" has no "type", or not one of its type',
    ],
    [
      { ...whole, tables: [{ ...lines, columns: [column('id'), { ...column('body'), encrypted: true }] }] },
      'column 1 of "lines" has "encrypted", which is no part of a manifest',
    ],
    [{ ...whole, tables: [{ ...lines, key: ['other'] }] }, '"lines" has no column "other"'],
  ] as const) {
    writeFileSync(`${folder}/sync/room.json`, JSON.stringify(held))
    git('commit', '-q', '-am', 'other')
    assert.deepEqual(mofu('breaking', '--against', 'HEAD'), { status: 2, said: `✗ sync/room.json at HEAD: not a manifest: ${why}` })
  }
  git('rm', '-q', '-r', 'sync')
  git('commit', '-q', '-m', 'none')
  assert.deepEqual(mofu('breaking', '--against', 'HEAD'), {
    status: 2,
    said: '✗ there is no manifest in sync at HEAD: nothing is compared',
  })
  assert.equal(mofu('breaking', '--against', one).status, 0)
  assert.equal(mofu('breaking').status, 2)

  // A configuration that is not there is said in a line, and not as an error thrown.
  const { status, stderr } = spawnSync(process.execPath, [bin, 'generate', '--config', 'none.ts'], {
    cwd: folder,
    encoding: 'utf8',
  })
  assert.equal(status, 2)
  assert.match(stderr, /^✗ none\.ts: /)
  assert.equal(stderr.trim().split('\n').length, 1)
  assert.deepEqual(mofu('breaking', '--against', 'nowhere'), { status: 2, said: '✗ git knows no commit "nowhere"' })
})

test('`mofu generate --watch` writes the files again when a file the configuration imports changes, and not when nothing has', async (t) => {
  const { spawn } = await import('node:child_process')
  const { readFileSync, statSync } = await import('node:fs')
  const folder = mkdtempSync(`${tmpdir()}/mofu-watch-`)
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const target = (name: string) => writeFileSync(folder + '/target.ts', `export const output = '${name}.ts'\n`)
  target('lines')
  writeFileSync(
    folder + '/mofu.config.ts',
    "import { output } from './target.ts'\n" + config([column('id')]).replace('generate: {}', 'generate: {typescript:output}'),
  )
  execFileSync(process.execPath, [bin, 'migrate', '--name', 'initial'], { cwd: folder })
  rmSync(folder + '/lines.ts')
  const watching = spawn(process.execPath, [bin, 'generate', '--watch'], { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => watching.kill())
  let said = ''
  watching.stdout.on('data', (d) => (said += d))
  watching.stderr.on('data', (d) => (said += d))
  const until = async (what: string, test: () => boolean) => {
    for (let i = 0; i < 200; i++) {
      if (test()) return
      await new Promise((done) => setTimeout(done, 50))
    }
    assert.fail(`${what}: ${said}`)
  }
  const exists = (file: string) => {
    try {
      return readFileSync(folder + '/' + file + '.ts', 'utf8').includes('export const lines')
    } catch {
      return false
    }
  }
  await until('initial output', () => exists('lines') && said.includes('wrote lines.ts'))
  target('marks')
  await until('updated target', () => exists('marks') && said.includes('wrote marks.ts'))
  const before = statSync(folder + '/marks.ts').mtimeMs
  target('marks')
  await until('unchanged output', () => said.includes('✓ marks.ts'))
  assert.equal(statSync(folder + '/marks.ts').mtimeMs, before)
  assert.equal(spawnSync(process.execPath, [bin, 'generate', '--watch', '--check'], { cwd: folder }).status, 2)
})
