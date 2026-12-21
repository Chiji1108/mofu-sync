import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { open, todos } from './generated/mofu.ts'

const token = parseEnv(readFileSync('worker/.env.local', 'utf8')).MOFU_TOKEN
if (!token) throw new Error('Start the Worker with pnpm --dir worker dev.')
const options = {
  file: ':memory:', server: 'http://127.0.0.1:8787/sync',
  identity: 'owner', token: async () => token,
}
await using phone = await open(options)
await using laptop = await open(options)
const id = crypto.randomUUID()
const home = phone.list(id)
const copy = laptop.list(id)
const pass = { signal: AbortSignal.timeout(15_000) }

await home.insert(todos, { id: 'a', title: 'Buy tea', createdAt: Date.now() })
await home.sync(pass)
await copy.sync(pass)
assert.equal((await copy.find(todos, 'a'))?.title, 'Buy tea')

await copy.byKey(todos, 'a').update({ done: true })
await copy.sync(pass)
await home.sync(pass)
assert.equal((await home.find(todos, 'a'))?.done, true)
console.log('Both devices have the completed task.')
