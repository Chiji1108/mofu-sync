import { SQLocal } from 'sqlocal'
import before from './before.sql?raw'
import type { app as App } from './app.ts'

const out = document.querySelector('#out')!
const say = (line: string) => (out.textContent += `\n${line}`)
const until = async (what: string, test: () => unknown) => {
  for (const end = Date.now() + 20_000; !(await test()); await new Promise((r) => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error(`it was waited for in vain: ${what}`)
}
const is = (found: unknown, wanted: unknown, what: string) => {
  if (JSON.stringify(found) !== JSON.stringify(wanted))
    throw new Error(`${what}: ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`)
}

const name = (what: string) => `${what}-${crypto.randomUUID().slice(0, 8)}`
/** A device whose app has had no sync until now: its file, with what its person wrote there. The numbers are SQLite's own. */
async function old(file: string, lists: Record<string, string[]>) {
  const was = new SQLocal({ databasePath: file })
  await was.batch((sql) => before.split('-- mofu:next').map((s) => sql(s)))
  for (const [list, titles] of Object.entries(lists)) {
    const [made] = await was.sql<{ id: number }>`insert into lists (name) values (${list}) returning id`
    await was.sql`insert into todos (listId, title, createdAt) select ${made!.id}, value, key from json_each(${JSON.stringify(titles)})`
  }
  await was.sql('PRAGMA user_version = 1')
  await was.destroy()
  return file
}
/** A tab with the app in it. */
async function open(file: string) {
  const frame = document.createElement('iframe')
  const ready = new Promise<void>((done) =>
    addEventListener('message', function on(e) {
      if (e.source === frame.contentWindow) (removeEventListener('message', on), done())
    }),
  )
  frame.src = `/test/app.html?file=${file}`
  document.querySelector('body')!.appendChild(frame)
  await ready
  const app = (frame.contentWindow as unknown as { app: typeof App }).app
  return Object.assign(app, {
    /** What its screen shows: each todo beneath its list. */
    shown: async () =>
      (
        await app.client.sql<{
          line: string
        }>`select lists.name || ': ' || title || iif(done, ' ✓', '') as line from todos join lists on lists.id = todos.listId order by 1`
      ).map((r) => r.line),
    kill: () => frame.remove(),
  })
}
type Rows = { lists: { id: string }[]; todos: { id: string; listId: string; title: string }[] }
const server = (who: string): Promise<Rows> => fetch(`/server/rows/${who}`).then((r) => r.json())

const tests: Record<string, () => Promise<string | void>> = {
  async 'what was there before is shown as it was, reaches the server once signed in, and joins what the other device had'() {
    const who = name('alice')
    const phone = await open(await old(name('phone'), { Home: ['milk', 'bread'], Work: ['report'] }))
    await phone.migrate()
    is(await phone.shown(), ['Home: bread', 'Home: milk', 'Work: report'], 'with nobody signed in')
    // Nobody is signed in yet, and the app goes on as it did.
    await phone.todos.add(await phone.todos.addList('Garden'), 'seeds')
    const here = ['Garden: seeds', 'Home: bread', 'Home: milk', 'Work: report']
    const actor = await phone.startSync(who)
    is(await phone.shown(), here, 'once signed in')
    await actor.waitForPendingWrites()
    const { lists, todos } = await server(who)
    is([lists.length, todos.length, todos.every((t) => lists.some((l) => l.id === t.listId))], [3, 4, true], 'what the server has')
    // Its rows have the same numbers as the phone's.
    const laptop = await open(await old(name('laptop'), { Books: ['Dune'], Home: ['lamp'] }))
    await laptop.migrate()
    await (await laptop.startSync(who)).waitForPendingWrites()
    const both = [...here, 'Books: Dune', 'Home: lamp'].sort()
    for (const device of [phone, laptop])
      await until('each shows what both had', async () => JSON.stringify(await device.shown()) === JSON.stringify(both))
    // What was there before is now a row as any other.
    const [milk] = await laptop.client.sql<{ id: string }>`select id from todos where title = 'milk'`
    await laptop.todos.finish(milk!.id)
    await until('the phone shows it done', async () => (await phone.shown()).includes('Home: milk ✓'))
    for (const device of [phone, laptop]) device.kill()
  },
  async 'the app is opened again and again, and what was there before is sent once'() {
    const who = name('bob')
    const file = await old(name('phone'), { Home: ['milk', 'bread'] })
    for (let i = 0; i < 3; i++) {
      const phone = await open(file)
      await (await phone.startSync(who)).waitForPendingWrites()
      is(await phone.client.sql`select count(*) as n from mofu_outbox`, [{ n: 0 }], 'what is left to send')
      phone.kill()
    }
    const { lists, todos } = await server(who)
    is([lists.length, todos.length], [1, 2], 'what the server has')
  },
  async 'two tabs meet the old file at once'() {
    const who = name('carol')
    const file = await old(name('laptop'), { Home: ['milk', 'bread'] })
    const tabs = [await open(file), await open(file)]
    await Promise.all(tabs.map((t) => t.migrate()))
    for (const actor of await Promise.all(tabs.map((t) => t.startSync(who)))) await actor.waitForPendingWrites()
    const { lists, todos } = await server(who)
    is([lists.length, todos.length], [1, 2], 'what the server has')
    for (const tab of tabs) is(await tab.shown(), ['Home: bread', 'Home: milk'], 'what each shows')
    for (const tab of tabs) tab.kill()
  },
  async 'the app is killed at any moment of it, and goes on where it was'() {
    const who = name('dave')
    const many = Array.from({ length: 500 }, (_, i) => `todo ${i}`)
    let killed = 0
    for (let ms = 0; ms < 200; ms += 20) {
      const file = await old(name('phone'), { [`List ${ms}`]: many })
      const phone = await open(file)
      let done = false
      void phone
        .migrate()
        .then(() => phone.startSync(who))
        .then((a) => a.waitForPendingWrites())
        .then(
          () => (done = true),
          () => {},
        )
      await new Promise((r) => setTimeout(r, ms))
      if (!done) killed++
      phone.kill()
      const again = await open(file)
      await (await again.startSync(who)).waitForPendingWrites()
      again.kill()
    }
    const { lists, todos } = await server(who)
    is([lists.length, todos.length, new Set(todos.map((t) => t.listId + t.title)).size], [10, 5000, 5000], 'what the server has')
    return `${killed} of 10 killed before the end`
  },
  async 'a file with a great deal in it'() {
    const who = name('erin')
    const phone = await open(await old(name('phone'), { All: Array.from({ length: 20_000 }, (_, i) => `todo ${i}`) }))
    const times = [performance.now()]
    await phone.migrate()
    times.push(performance.now())
    const actor = await phone.startSync(who)
    times.push(performance.now())
    await actor.waitForPendingWrites()
    times.push(performance.now())
    is((await server(who)).todos.length, 20_000, 'what the server has')
    phone.kill()
    const [migrated, started, sent] = times.slice(1).map((t, i) => Math.round(t - times[i]!))
    return `20,000 rows: ${migrated} ms to migrate, ${started} ms to start, ${sent} ms until the server had them`
  },
}

let failed = 0
out.textContent = navigator.userAgent
for (const [what, run] of Object.entries(tests)) {
  try {
    say(`ok    ${what}${((x) => (x ? ` (${x})` : ''))(await run())}`)
  } catch (e) {
    failed++
    say(`FAIL  ${what}: ${(e as Error).stack}`)
  }
}
say(failed ? `${failed} failed` : 'all passed')
