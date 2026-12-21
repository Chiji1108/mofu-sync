// Run `pnpm demo` in this directory. A disposable workerd process
// provides the same actor as the deployable example.
import assert from 'node:assert/strict'
import { add } from '@mofu-sync/orm'
import { sqlite } from '@mofu-sync/orm/node'
import { notes, open } from './generated/mofu.ts'

const server = process.env.MOFU_TEST_SERVER
if (!server) throw new Error('Run pnpm demo to start the example worker.')
const phone = sqlite()
const laptop = sqlite()
const local = await open({ database: phone })
const home = local.notebook('home')
await home.insert(notes, { id: 'first', title: 'Coffee', draft: 'Only here' })
console.log('Before sign-in', (await home.from(notes).first())?.title)
local.close()

const config = { server, identity: 'demo', token: async () => 'local-test' }
const phoneApp = await open({ ...config, database: phone })
const first = phoneApp.notebook('home')
const laptopApp = await open({ ...config, database: laptop })
const second = laptopApp.notebook('home')
const live = second.from(notes).orderBy(notes.c.title.asc()).watch()
const stop = live.subscribe(() => {
  if (live.current.state === 'ready') console.table(live.current.value, ['title', 'views'])
})
const signal = AbortSignal.timeout(10_000)
try {
  await first.sync({ signal })
  await second.sync({ signal })
  assert.equal((await second.from(notes).first())?.draft, null)
  const key = notes.c.id.eq('first')
  await Promise.all([
    first
      .from(notes)
      .where(key)
      .update({ views: add(2) }),
    second
      .from(notes)
      .where(key)
      .update({ views: add(3) }),
  ])
  await Promise.all([first.sync({ signal }), second.sync({ signal })])
  await Promise.all([first.sync({ signal }), second.sync({ signal })])
  assert.equal((await first.from(notes).first())?.views, 5)
  assert.equal((await second.from(notes).first())?.views, 5)
  assert.equal((await first.from(notes).first())?.draft, 'Only here')
  console.log('Both devices have 5 views. The draft stayed on the phone.')
} finally {
  stop()
  phoneApp.close()
  laptopApp.close()
  await Promise.all([phone.close(), laptop.close()])
}
