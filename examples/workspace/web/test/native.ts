// Exercise all four generated clients against the actual Workspace Worker.
// No shared database, no mocked identity and no WebSocket connection.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { arrival, syncToken } from '@mofu-sync/orm'
import { sqlite } from '@mofu-sync/orm/node'
import { channels, files, messages, myTasks, open, person, profiles, tasks, workspace } from '../src/sync.gen.ts'
import { Store } from './store.ts'
import { testLink } from '@mofu-sync/testing'
import { worker } from './worker.ts'

const host = await worker()
const origin = 'http://' + host.at
const relay = await testLink(origin)
function loseReceipt(step: number | 'complete') {
  relay.clear()
  relay.next((event) => (step === 'complete' ? event.kind === 'complete' : event.kind === 'part' && event.part === step), 'lose')
}
function delivered() {
  return relay.events
    .filter((event) => event.status === 204 && (event.kind === 'part' || event.kind === 'complete'))
    .map((event) => (event.kind === 'part' ? String(event.part) : 'complete'))
}
const db = sqlite()
const login = { name: 'Native', email: 'native@example.test', password: crypto.randomUUID() }
const post = async (path: string, body: object, session?: string) => {
  const response = await fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...(session && { authorization: 'Bearer ' + session }) },
    body: JSON.stringify(body),
  })
  assert.equal(response.status, 200, path)
  return response
}
try {
  const signed = await post('/api/auth/sign-up/email', login)
  const {
    user: { id: identity },
  } = (await signed.json()) as { user: { id: string } }
  const session = signed.headers.get('set-auth-token')!
  const { id } = (await (await post('/workspaces', {}, session)).json()) as { id: string }
  for (let n = 0; await host.db.prepare('SELECT count(*) n FROM mofu_auth_events').first<number>('n'); n++) {
    if (n > 100) throw new Error('Initial profile was not delivered')
    await delay(20)
  }

  async function run(dir: string, cmd: string, ...args: string[]) {
    const result = await post('/api/auth/sign-in/email', login)
    const credential = result.headers.get('set-auth-token')!
    assert.ok(credential)
    const child = spawn(cmd, args, {
      cwd: resolve(import.meta.dirname, '../..', dir),
      stdio: 'inherit',
      env: {
        ...process.env,
        MOFU_WORKSPACE_URL: relay.url,
        MOFU_FILE_FAULT: dir,
        MOFU_WORKSPACE: id,
        MOFU_ACCOUNT: identity,
        MOFU_LOGIN: credential,
      },
    })
    const [code] = await once(child, 'exit')
    await post('/api/auth/sign-out', {}, credential)
    assert.equal(code, 0, cmd + ' failed')
  }

  loseReceipt(2)
  await run('ios', 'swift', 'test')
  assert.deepEqual(delivered(), ['1', '2', '2', 'complete'])
  loseReceipt('complete')
  await run('android', 'gradle', 'testDebugUnitTest', 'assembleDebug', '--console=plain')
  assert.deepEqual(delivered(), ['1', '2', 'complete'])
  loseReceipt(2)
  await run('desktop', 'cargo', 'test')
  assert.deepEqual(delivered(), ['1', '2', '2', 'complete'])
  assert.equal(relay.upgrades, 0)
  const client = await open({
    attachments: new Store(),
    database: db,
    server: origin + '/sync',
    identity,
    token: syncToken({ endpoint: origin + '/api/mofu/token', identity, session: async () => session }),
  })
  try {
    const group = client.actor(workspace, id)
    await Promise.all([group.sync(), client.actor(person, identity).sync()])
    assert.equal((await client.from(profiles).first())?.name, 'Native')
    const release = await client.from(tasks).first()
    assert.equal(release?.notes.text, 'Swift + Kotlin + Rust')
    assert.equal(release.votes, 2)
    assert.equal(release.done, true)
    assert.equal((await client.from(myTasks).first())?.done, true)
    const channel = (await client.from(channels).first())!.id
    await group.partition(messages, channel).loadNewest()
    const rows = await client.from(messages).orderBy(arrival(messages).asc()).all()
    assert.deepEqual(
      rows.map((m) => m.body),
      ['First', 'Second', 'Third'],
    )
    const sent = await client.from(files).all()
    assert.equal(sent.length, 3)
    for (const row of sent) {
      const file = await group.attachments.download(row.file, { signal: AbortSignal.timeout(15_000) })
      const value = { swift: 83, kotlin: 75, rust: 82 }[row.id]!
      assert.equal(file.size, 9 * 1024 ** 2)
      assert.equal(row.file.name, row.id + '.bin')
      assert.ok(Buffer.from(await file.arrayBuffer()).equals(Buffer.alloc(file.size, value)))
    }
    console.log('Workspace passed. Four sign-ins, three multipart attachments, recovery after lost receipts, zero upgrades.')
  } finally {
    client.close()
  }
} finally {
  await relay.stop()
  await db.close()
  await host.stop()
}
