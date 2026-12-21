import type { SQLocal } from 'sqlocal'
import { workspace as definition } from '../src/sync.gen.ts'
import type { sync } from './instead/sync.ts'

// Devices side by side, each a frame with the app in it and a database of its own. What is done is done as a person does
// it, by the buttons and the boxes, and what is looked at is what is on the screen.

const out = document.querySelector('#out')!
const say = (line: string) => (out.textContent += `\n${line}`)
const until = async (what: string, test: () => unknown) => {
  for (const end = Date.now() + 15_000; !(await test()); await new Promise((r) => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error(`it was waited for in vain: ${what}`)
}
const is = (found: unknown, wanted: unknown, what: string) => {
  if (JSON.stringify(found) !== JSON.stringify(wanted))
    throw new Error(`${what}: ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`)
}

type App = Window & { sync: typeof sync; sqlite: SQLocal; network(on: boolean, late?: number): void }
class Device {
  frame = document.createElement('iframe')
  id: string
  workspace: string
  constructor(id: string, workspace: string) {
    this.id = id
    this.workspace = workspace
    document.querySelector('#devices')!.appendChild(this.frame)
  }
  async open(channel?: string) {
    const loaded = new Promise((done) => this.frame.addEventListener('load', done, { once: true }))
    this.frame.src = `/workspaces/${this.workspace}${channel ? `/channels/${channel}` : ''}?device=${this.id}`
    await loaded
    await until(
      `${this.id} shows its workspace`,
      () => this.text.includes('Channels') && (!channel || this.doc.querySelector('[placeholder="A message"]')),
    )
    return this
  }
  get app() {
    return this.frame.contentWindow as App
  }
  get doc() {
    return this.frame.contentDocument!
  }
  get text() {
    return this.doc.body.innerText
  }
  get actor() {
    return this.app.sync.actor(definition, this.workspace)
  }
  /** A file of the app's that no screen of it uses, as a screen would have it. */
  module<T>(name: string): Promise<T> {
    return (this.app as unknown as { eval(code: string): Promise<T> }).eval(`import('/src/${name}')`)
  }
  /** Every line of the channel, as it is read: `— New —` and what is missing are among them. */
  /** The tasks and the messages on the screen. Who is in the workspace is not among them. */
  get lines() {
    return [...this.doc.querySelectorAll<HTMLElement>('section:not([aria-label="Members"]) ul li')]
      .map((li) => li.innerText.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  }
  line(has: string) {
    return this.lines.find((l) => l.includes(has))
  }
  button(name: string, beside?: string) {
    const within = beside
      ? [...this.doc.querySelectorAll<HTMLElement>('section ul li')].find((li) => li.innerText.includes(beside))
      : this.doc
    return [...(within?.querySelectorAll<HTMLElement>('button, a') ?? [])].find((b) => b.innerText.trim().startsWith(name))
  }
  async press(name: string, beside?: string) {
    await until(`${this.id} has "${name}"`, () => this.button(name, beside))
    this.button(name, beside)!.click()
  }
  /** Types into a box. */
  async type(words: string, box: string) {
    await until(`${this.id} has ${box}`, () => this.doc.querySelector(box))
    const input = this.doc.querySelector<HTMLInputElement>(box)!
    Object.getOwnPropertyDescriptor((this.app as unknown as typeof globalThis).HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      words,
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return input
  }
  /** Types into a box, and sends it. */
  async write(words: string, box = '[placeholder="A message"]') {
    const input = await this.type(words, box)
    await new Promise((r) => setTimeout(r, 50))
    input.form!.requestSubmit()
  }
  search = (words: string) => this.type(words, '[placeholder="Search messages"]')
  /** What the search shows: each message it found, and what it says beneath them. */
  get found() {
    return [...this.doc.querySelectorAll<HTMLElement>('search li, search [role=status]')].map((l) =>
      l.innerText.replace(/\s+/g, ' ').trim(),
    )
  }
  toEnd() {
    const list = this.doc.querySelector<HTMLElement>('section > div')!
    list.scrollTop = list.scrollHeight
  }
  /** Whether a line is within what the list shows. */
  inSight(has: string) {
    const li = [...this.doc.querySelectorAll<HTMLElement>('section ul li')].find((l) => l.innerText.includes(has))
    if (!li) return false
    const [a, b] = [li.getBoundingClientRect(), this.doc.querySelector('section > div')!.getBoundingClientRect()]
    return a.bottom > b.top && a.top < b.bottom
  }
  /** The number beside the channel. */
  get unread() {
    return Number(/# general (\d+)/.exec(this.button('# general')?.innerText.replace(/\s+/g, ' ') ?? '')?.[1] ?? 0)
  }
  focus() {
    this.app.dispatchEvent(new Event('focus'))
  }
  async close() {
    const { closeTab } = await this.module<typeof import('../src/sign-out.ts')>('sign-out.ts')
    await closeTab()
    this.frame.remove()
  }
}

/** A workspace of Alice's and Bob's, with one channel. */
async function workspace() {
  const id = crypto.randomUUID().slice(0, 8)
  const tell = (what: string, about: object = {}) =>
    fetch(`/server/do/workspaces/${id}/${what}`, { method: 'POST', body: JSON.stringify(about) }).then(
      (r) => r.json() as Promise<any>,
    )
  const channelId: string = await tell('create')
  return {
    id,
    channelId,
    tell,
    device: (name: string) => new Device(`${id}-${name}`, id),
    say: (from: number, rows: number, who = 'bob') => tell('say', { channelId, who, from, rows }),
    delete: (line: number) => tell('delete', { channelId, from: line }),
    messages: (): Promise<{ id: string; author: string; body: string }[]> => tell('messages', { channelId }),
    react: (line: number, who: string) => tell('react', { channelId, from: line, who }),
    reactions: (): Promise<{ messageId: string; userId: string; emoji: string }[]> => tell('reactions'),
    reads: (): Promise<{ userId: string; readTo: number }[]> => tell('reads'),
  }
}

/** Tabs of one browser, in which Alice is signed in. Elsewhere here Alice and Bob share one, and it is said of neither. The first may be deaf to the others. */
async function together(w: Awaited<ReturnType<typeof workspace>>, count: number, deaf = false) {
  localStorage.setItem('me', 'alice')
  const tabs: Device[] = []
  if (deaf) sessionStorage.setItem('deaf', 'yes')
  for (let i = 0; i < count; i++) {
    tabs.push(await w.device('alice-laptop').open(w.channelId))
    sessionStorage.removeItem('deaf')
  }
  for (const tab of tabs) await until('it is shown', () => tab.line('line 2'))
  is((await bytes(tabs[0]!.id)) > 0, true, 'a database')
  // Asked with something unsent, it would say so and stay.
  for (const tab of tabs) await until('the mark is sent', () => tab.app.sync.pending.current.length === 0)
  return tabs as [Device, Device]
}
/** Whether a tab has gone to another page. */
const leaves = (tab: Device) => {
  const left = { done: false }
  tab.frame.addEventListener('load', () => (left.done = true), { once: true })
  return left
}
/** What the files of a device take. SQLocal makes an empty one again for a tab that had it open. */
async function bytes(device: string) {
  let n = 0
  for await (const [name, file] of (
    (await navigator.storage.getDirectory()) as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }
  ).entries())
    if (name.includes(device))
      n += await file.getFile().then(
        (f) => f.size,
        () => 0,
      ) // it may be gone by now
  return n
}

type Cases = Record<string, () => Promise<void>>
const messages: Cases = {
  async 'from one channel to another and back: each shows its own messages, and what is written goes to the one on the screen'() {
    const w = await workspace()
    await w.tell('channel', { channelId: 'random' })
    await w.say(0, 3)
    await w.tell('say', { channelId: 'random', who: 'bob', from: 100, rows: 2 })
    const alice = await w.device('alice-laptop').open(w.channelId)
    await until('the first channel is shown', () => alice.line('line 2'))
    const { app } = alice
    for (const [name, has, not, words] of [
      ['# random', 'line 101', 'line 2', 'in random'],
      ['# general', 'line 2', 'line 101', 'in general'],
    ] as const) {
      await alice.press(name)
      await until(`${name} is shown, and not the one before`, () => alice.line(has) && !alice.line(not))
      await alice.write(words)
      await until(`what was written in ${name} is sent`, () => alice.line(words) && !alice.doc.querySelector('small'))
    }
    is(alice.line('in random'), undefined, "the other channel's message")
    is(alice.app === app && !!app.sync, true, 'the app is the one that was opened')
    const said = [w.channelId, 'random'].map(async (channelId) =>
      ((await w.tell('messages', { channelId })) as { author: string; body: string }[])
        .filter((m) => m.author === 'alice')
        .map((m) => m.body),
    )
    is(await Promise.all(said), [['in general'], ['in random']], 'what each channel has on the server')
    await alice.close()
  },
  async 'unread: the list counts what no device holds, the channel opens where reading stopped, and reading it on one device clears the other'() {
    const w = await workspace()
    await w.say(0, 120)
    const [laptop, phone] = [await w.device('alice-laptop').open(w.channelId), await w.device('alice-phone').open()]
    // Never here before: the newest page, with nothing called new, and it is read to its end.
    await until('the newest page is shown', () => laptop.line('line 119'))
    is([laptop.lines.length, laptop.line('New')], [50, undefined], 'the lines')
    await until('the server has the mark', async () => (await w.reads()).length === 1)
    await until(
      'nothing is unread on the phone, which never opened the channel',
      () => phone.button('# general') && phone.unread === 0,
    )
    const { readTo } = (await w.reads())[0]!

    await laptop.open()
    await w.say(120, 200)
    phone.focus()
    await until('the phone shows how many', () => phone.unread === 200)
    laptop.focus()
    await until('the laptop shows how many', () => laptop.unread === 200)

    // The phone has none of it yet. It opens at the first that is new, with what came before it and the newest, and nothing is read by that.
    await phone.open(w.channelId)
    await until(
      'the new messages begin, and what is missing is said',
      () => phone.lines.includes('New') && phone.lines.includes('Messages are missing here') && phone.line('line 319'),
    )
    const { lines } = phone
    const at = lines.indexOf('New')
    is(
      [lines[at - 1]!.includes('line 119'), lines[at + 1]!.includes('line 120'), phone.inSight('New')],
      [true, true, true],
      'where they begin',
    )
    const gap = lines.indexOf('Messages are missing here')
    is([lines[gap - 1]!.includes('line 169'), lines[gap + 1]!.includes('line 270')], [true, true], 'what is missing')
    await new Promise((r) => setTimeout(r, 300))
    is((await w.reads())[0]!.readTo, readTo, 'the mark of what is not yet read')

    // A device that has never been used opens there too: the mark is another's, and comes before the channel is shown from it.
    const tablet = await w.device('alice-tablet').open(w.channelId)
    // The newest page can render before the separate load around the other device's mark.
    await until(
      'the tablet shows both the newest page and the unread boundary',
      () => tablet.line('line 319') && tablet.lines.includes('New') && tablet.line('line 120'),
    )
    is(
      [tablet.lines[tablet.lines.indexOf('New') + 1]?.includes('line 120'), (await w.reads())[0]!.readTo],
      [true, readTo],
      'where the tablet opens, and the mark',
    )
    await tablet.close()

    // What is missing is filled in, and then there is no gap.
    // The rows and the ranges are told apart, so for a moment the button is an old one: pressed then, it asks for nothing.
    // It is pressed as a person presses it. Each press is a load that is waited for, and a hundred a second are more
    // than a slow machine looks at in the time: the page that is missing is then not asked for.
    const numbers = () => phone.lines.flatMap((l) => /line (\d+)/.exec(l)?.[1] ?? []).map(Number)
    let pressed = 0
    await until('none is missing', () => {
      if (Date.now() - pressed > 200) ((pressed = Date.now()), phone.button('Messages are missing here')?.click())
      return numbers().every((n, i, all) => i === 0 || n === all[i - 1]! + 1)
    })
    is([numbers()[0]! < 120, numbers().at(-1)], [true, 319], 'the messages')
    await until('nothing is said to be missing', () => !phone.button('Messages are missing here'))

    // Read to the end on one, it is read on the other, and the line stays for who is reading.
    phone.toEnd()
    await until('the laptop shows none', () => laptop.unread === 0)
    is(phone.lines.includes('New'), true, 'the line')

    // The message it was drawn above is deleted, and what comes after is read all the same.
    await w.delete(120)
    await until('it is gone', () => !phone.line('line 120'))
    await w.say(320, 1)
    await until('the next is read', async () => phone.line('line 320') && (await w.reads())[0]!.readTo > readTo + 201)
    for (const d of [phone, laptop]) await d.close()
  },
  async "a read mark never moves back, and is nobody else's to see"() {
    const w = await workspace()
    await w.say(0, 10)
    const [laptop, phone, bob] = [
      await w.device('alice-laptop').open(w.channelId),
      await w.device('alice-phone').open(),
      await w.device('bob-laptop').open(w.channelId),
    ]
    const marks = (d: Device) => d.app.sqlite.sql<{ userId: string; readTo: number }>`select userId, readTo from reads`
    await until('both have a mark', async () => (await w.reads()).length === 2)
    const high = (await w.reads()).find((r) => r.userId === 'alice')!.readTo
    await until('the phone has it', async () => (await marks(phone))[0]?.readTo === high)
    // A phone that was away writes what it knew.
    phone.app.network(false)
    await phone.app.sqlite.sql`update reads set readTo = 1`
    phone.app.network(true)
    await phone.actor.waitForPendingWrites({ signal: AbortSignal.timeout(15_000) })
    is([(await marks(phone))[0]!.readTo, (await w.reads()).find((r) => r.userId === 'alice')!.readTo], [high, high], 'the mark')
    is(
      (await marks(bob)).map((r) => r.userId),
      ['bob'],
      'the marks Bob has',
    )
    // A message that is not for her is not counted.
    await bob.app.sqlite.sql`insert into blocks (workspace, blocker, blocked) values (${bob.workspace}, 'bob', 'alice')`
    await bob.actor.waitForPendingWrites()
    await laptop.open()
    await bob.write('not for alice')
    await until('it is sent', async () => (await w.messages()).length === 11)
    await w.say(10, 1)
    phone.focus()
    await until('the one that is for her is counted', () => phone.unread > 0)
    is(phone.unread, 1, 'what is unread')
    for (const d of [laptop, phone, bob]) await d.close()
  },
  async 'a file: sent with a message, shown at once by the device that has it, and by another from the server'() {
    const w = await workspace()
    const [alice, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('bob-laptop').open(w.channelId)]
    // A picture, as one picked: the app is given it as its own button gives it.
    const canvas = new OffscreenCanvas(40, 30)
    canvas.getContext('2d')!.fillRect(0, 0, 40, 30)
    const picture = new File([await canvas.convertToBlob({ type: 'image/png' })], 'p.png', { type: 'image/png' })
    const { sendFile } = await alice.module<{ sendFile(workspace: unknown, channelId: string, picked: File): Promise<void> }>(
      'files.ts',
    )
    await sendFile(alice.actor, w.channelId, picture)
    const shown = (d: Device) => d.doc.querySelector<HTMLImageElement>('img[alt="p.png"]')
    await until('she shows it', () => shown(alice))
    // He has none of its bytes until his device has read them from the server, and then shows the same.
    await until('he shows it', () => shown(bob))
    const held = async (d: Device) =>
      new Uint8Array(await (await (d.app as unknown as typeof globalThis).fetch(shown(d)!.src)).arrayBuffer())
    is([...(await held(bob))], [...new Uint8Array(await picture.arrayBuffer())], 'the bytes he shows')
    is([shown(bob)!.getAttribute('width'), shown(bob)!.getAttribute('height')], ['40', '30'], 'its size, as the row says it')
    for (const d of [alice, bob]) await d.close()
  },
  async 'sending: a message waits, is sent by itself, and an edit of it is another thing to wait for'() {
    const w = await workspace()
    await w.say(0, 3)
    const [alice, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('bob-laptop').open(w.channelId)]
    await until('both show the channel', () => alice.line('line 2') && bob.line('line 2'))
    const states = new Set<string>()
    new MutationObserver(() => alice.doc.querySelectorAll('small').forEach((s) => states.add(s.innerText))).observe(
      alice.doc.body,
      { childList: true, subtree: true, characterData: true },
    )

    alice.app.network(false)
    await alice.write('first')
    await until('it waits', () => alice.line('first')?.includes('Waiting for a connection'))
    await w.say(3, 1)
    alice.app.network(true, 200)
    await until(
      'it is sent',
      () =>
        alice.line('first') &&
        !alice.line('first')!.includes('Waiting') &&
        !alice.line('first')!.includes('Sending') &&
        bob.line('first'),
    )
    // Bob wrote while she was away, and his reached the server before hers.
    is(alice.lines.findIndex((l) => l.includes('line 3')) < alice.lines.findIndex((l) => l.includes('first')), true, 'the order')
    is(states.has('Sending…'), true, `"Sending…" among ${[...states]}`)

    await alice.write('second')
    await until('the second is sent', () => bob.line('second'))
    await until('nothing waits', () => !alice.doc.querySelector('small'))
    states.clear()
    await alice.press('Edit', 'first')
    await alice.write('first, edited', '[aria-label="The message"]')
    await until('Bob has the edit', () => bob.line('first, edited'))
    await until('it is saved', () => !alice.doc.querySelector('small'))
    is([...states], ['Saving the edit…'], 'what was shown of the edit')
    alice.app.network(false)
    await alice.press('Edit', 'first, edited')
    await alice.write('first, again', '[aria-label="The message"]')
    await until('the edit waits', () => alice.line('first, again')?.includes('Waiting for a connection'))
    is(
      alice.lines.findIndex((l) => l.includes('first, again')) < alice.lines.findIndex((l) => l.includes('second')),
      true,
      'its place',
    )
    alice.app.network(true)
    await until('Bob has it too', () => bob.line('first, again'))
    for (const d of [alice, bob]) await d.close()
  },
  async 'a message the server refuses keeps its words over a closed tab, and is changed and sent again'() {
    const w = await workspace()
    await w.say(0, 3)
    const long = `${'x'.repeat(4000)}!`
    const [alice, bob] = [w.device('alice-laptop'), await w.device('bob-laptop').open(w.channelId)]
    await alice.open(w.channelId)
    await until('the channel is shown', () => alice.line('line 2'))
    await alice.write(long)
    const alert = () => alice.doc.querySelector<HTMLElement>('[role=alert]')?.innerText
    await until('it is refused', () => alert()?.includes('Not sent: a message has at most 4,000 characters'))
    is(alice.lines.filter((l) => l.includes('xxxx')).length, 1, 'how often it is shown')
    // As it is it would be refused again.
    await alice.press('Try again')
    await until(
      'it is refused again',
      async () =>
        (await alice.app.sqlite.sql`select 1 from unsaved`).length === 1 &&
        (await alice.app.sqlite.sql`select 1 from mofu_outbox`).length === 0,
    )
    await alice.open(w.channelId)
    await until('it is there when the app is opened again', () => alert()?.includes('Not sent'))
    await alice.press('Change')
    await alice.write('short', '[aria-label="The message"]')
    await until('Bob has it', () => bob.line('short'))
    await until('nothing is left of it', () => !alert())
    is(
      (await w.messages()).filter((m) => m.author === 'alice').map((m) => m.body),
      ['short'],
      'what she sent',
    )

    // An edit: the message stays as it was, and beneath it is what she wrote.
    await alice.press('Edit', 'short')
    await alice.write(long, '[aria-label="The message"]')
    await until('the edit is refused', () => alert()?.includes('The edit was not saved'))
    // The copy and the messages are two queries, and nothing says which is on the screen first.
    await until('the message is as it was', () => alice.line('alice short'))
    await alice.press('Change')
    await alice.write('shorter', '[aria-label="The message"]')
    await until('Bob has the edit', () => bob.line('shorter'))

    // Written and edited while away, and refused: the copy has the words of the edit.
    alice.app.network(false)
    await alice.write(`${long} one`)
    await alice.press('Edit', '! one')
    await alice.write(`${long} two`, '[aria-label="The message"]')
    await until('the edit is written', () => alice.line('! two'))
    alice.app.network(true)
    await until('one copy, as edited', () => alert()?.includes('! two') && alert()?.includes('Not sent'))
    is(
      [alice.doc.querySelectorAll('[role=alert]').length, alice.doc.querySelectorAll('li[role=status]').length],
      [1, 0],
      'the copies, and what is said beside them',
    )
    await alice.press('Drop')
    await until('it is dropped', () => !alert())

    await until('all is answered', async () => (await alice.app.sqlite.sql`select 1 from mofu_outbox`).length === 0)
    is((await w.messages()).length, 4, 'the messages')
    for (const d of [alice, bob]) await d.close()
  },
}

const collaboration: Cases = {
  async 'who is typing is seen by the others in every tab, not by those they blocked, and is gone with the tab'() {
    const w = await workspace()
    await w.say(0, 3)
    const [alice, bob, other] = [
      await w.device('alice-laptop').open(w.channelId),
      await w.device('bob-laptop').open(w.channelId),
      await w.device('bob-laptop').open(w.channelId),
    ]
    for (const d of [alice, bob, other])
      await until('the channel is shown', () => d.line('line 2') && d.actor.connection.current === 'synced')
    await alice.type('I am', '[placeholder="A message"]')
    for (const d of [bob, other]) await until('it is seen', () => d.text.includes('alice typing…'))
    is(alice.text.includes('typing…'), false, 'what she sees of herself')
    // In the tab that does not connect.
    await other.type('so am I', '[placeholder="A message"]')
    await until('Alice sees him', () => alice.text.includes('bob typing…'))
    // One who comes later is told, and one who goes without a word is gone.
    const phone = await w.device('alice-phone').open(w.channelId)
    await until('her phone is told', () => phone.text.includes('alice, bob typing…') || phone.text.includes('bob, alice typing…'))
    // As a tab is closed.
    const from = performance.now()
    other.frame.src = 'about:blank'
    await until('he is gone', () => !alice.text.includes('bob typing…'))
    is(performance.now() - from < 2000, true, 'at once')
    // He blocks her: what he says of himself from then on is not for her.
    await bob.app.sqlite.sql`insert into blocks (workspace, blocker, blocked) values (${bob.workspace}, 'bob', 'alice')`
    await bob.actor.waitForPendingWrites()
    await bob.type('behind her back', '[placeholder="A message"]')
    await new Promise((r) => setTimeout(r, 500))
    is(
      [alice, phone].map((d) => d.text.includes('bob typing…')),
      [false, false],
      'what she sees of him',
    )
    for (const d of [alice, bob, phone]) await d.close()
  },
  async 'a task that is done is cheered once, by whoever is connected, and is on the list of the person it is given to'() {
    const w = await workspace()
    const [alice, bob, home] = [await w.device('alice-laptop').open(), await w.device('bob-laptop').open(), w.device('bob-phone')]
    const loaded = new Promise((done) => home.frame.addEventListener('load', done, { once: true }))
    home.frame.src = `/?device=${home.id}`
    await loaded
    const title = `Water the plants ${w.channelId.slice(0, 4)}`
    await alice.write(title, '[placeholder="A task"]')
    await until('Bob has it', () => bob.text.includes(title))
    const [task] = await alice.app.sqlite.sql<{ id: string }>`select id from tasks where title = ${title}`
    const { assign } = await alice.module<typeof import('../src/tasks.ts')>('tasks.ts')
    await assign(task!.id, 'bob')
    await until('it is on his list, on a device that does not hold the workspace', () => home.text.includes(title))
    is((await home.app.sqlite.sql`select 1 from tasks`).length, 0, 'what that device has of the workspace')
    alice.doc.querySelector<HTMLElement>('[role=checkbox]')!.click()
    for (const d of [alice, bob]) await until('it is cheered', () => d.text.includes('A task is done'))
    await until('it is done on his list', () => home.text.includes(`✓ ${title}`))
    await until('the cheer is over', () => !bob.text.includes('A task is done'))
    await assign(task!.id, 'alice')
    await until('it is his no more', () => !home.text.includes(title))
    for (const d of [alice, bob, home]) await d.close()
  },
  async 'notes: what two people write in one document, connected or not, is in both, and the list of tasks is as it was'() {
    const w = await workspace()
    const [alice, bob] = [await w.device('alice-laptop').open(), await w.device('bob-laptop').open()]
    await alice.write('A task with notes', '[placeholder="A task"]')
    await until('Bob has the task', () => bob.text.includes('A task with notes'))
    const [task] = await alice.app.sqlite.sql<{ id: string }>`select id from tasks`
    const open = async (d: Device) => (await d.module<typeof import('../src/notes.ts')>('notes.ts')).openNotes(task!.id)
    const [hers, his] = [await open(alice), await open(bob)]
    const words = (notes: typeof hers) => notes.text
    hers.change('milk')
    await until('Bob reads it', () => words(his) === 'milk')
    // Each writes while neither hears the other.
    for (const d of [alice, bob]) d.app.network(false)
    hers.change('milk and bread')
    his.change('buy milk')
    // Closing waits for the local transaction, even while offline.
    await hers.close()
    await his.close()
    for (const d of [alice, bob]) d.app.network(true)
    for (const d of [alice, bob]) {
      const again = await open(d)
      await until(`${d.id} has both`, () => words(again) === 'buy milk and bread')
      await again.close()
      is(d.text.includes('A task with notes'), true, 'the list of tasks')
      await d.actor.waitForPendingWrites()
    }
    await alice.write('Another task', '[placeholder="A task"]')
    for (const d of [alice, bob]) await until('the list goes on', () => d.text.includes('Another task'))
    for (const d of [alice, bob]) await d.close()
  },
  async 'removed while away: the rest goes on, what was written is kept, and after a new invitation it is the person who sends it'() {
    const w = await workspace()
    await w.say(0, 3)
    const [alice, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('bob-laptop').open(w.channelId)]
    await until('both show the channel', () => alice.line('line 2') && bob.line('line 2'))
    bob.app.network(false)
    await bob.write('while away')
    await until('it waits', () => bob.line('while away')?.includes('Waiting for a connection'))
    is(await w.tell('remove', { who: 'bob' }), true, 'the removal')
    bob.app.network(true)
    await until('he is told', () => bob.text.includes('You no longer have access to this workspace'))
    is(
      [!!bob.line('line 2'), !!bob.line('while away'), (await w.messages()).length],
      [true, true, 3],
      'what is kept, and what was sent',
    )
    // It is not taken off the device before he has been asked twice.
    await bob.press('Remove from this device')
    await until(
      'he is asked again',
      () => bob.button('Remove it all the same') && bob.text.includes('Some changes have not reached the server yet'),
    )

    await w.tell('invite', { who: 'bob' })
    await bob.press('Connect again')
    await until('it was not sent, and is his to send', () =>
      bob.doc.querySelector<HTMLElement>('[role=alert]')?.innerText.includes('Not sent: it was never sent'),
    )
    is((await w.messages()).length, 3, 'the messages before he says so')
    await bob.press('Try again')
    await until('Alice has it', () => alice.line('while away'))
    for (const d of [alice, bob]) await d.close()
  },
  async 'removed while connected: told at once and sent nothing more, and the workspace goes from the device when asked'() {
    const w = await workspace()
    await w.say(0, 3)
    const [alice, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('bob-laptop').open(w.channelId)]
    await until('both show the channel', () => alice.line('line 2') && bob.line('line 2'))
    await until('both have said how far they read', async () => (await w.reads()).length === 2)
    await bob.actor.waitForPendingWrites()
    // Asked by one who may not, and of the owner, nothing happens.
    is(await w.tell('remove', { who: 'alice' }), false, 'the owner')
    is(await w.tell('remove', { who: 'bob' }), true, 'the removal')
    await alice.write('now that he is gone')
    await until('he is told', () => bob.text.includes('You no longer have access to this workspace'))
    await until('it is sent', async () => (await w.messages()).length === 4)
    is(bob.line('now that'), undefined, 'what he was sent')
    await until('the members are one', async () => (await alice.app.sqlite.sql`select 1 from members`).length === 1)
    await bob.press('Remove from this device')
    await until('it is gone', async () => (await bob.app.sqlite.sql`select 1 from messages`).length === 0)
    // Who is in is not a device's to write.
    await alice.app.sqlite.sql`insert into members (workspace, userId, role) values (${alice.workspace}, 'mallory', 'member')`
    await alice.actor.waitForPendingWrites()
    is(
      (await w.tell('members')).map((m: { userId: string }) => m.userId),
      ['alice'],
      'the members',
    )
    for (const d of [alice, bob]) await d.close()
  },
  async 'unsent: it goes from everyone, whatever was being done to it, and one written and taken back in one batch is seen by no one'() {
    const w = await workspace()
    const [alice, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('bob-laptop').open(w.channelId)]
    await alice.write('to be taken back')
    await until('Bob has it', () => bob.line('to be taken back'))
    const phone = await w.device('alice-phone').open(w.channelId)
    await until('her phone has it', () => phone.line('to be taken back'))
    // Edited on one device while away, and taken back on the other: it stays gone.
    phone.app.network(false)
    await phone.press('Edit', 'to be taken back')
    await phone.write('edited', '[aria-label="The message"]')
    await until('the edit is written', () => phone.line('edited'))
    await alice.press('Unsend', 'to be taken back')
    await until('it is gone', () => !bob.line('to be taken back') && !alice.line('to be taken back'))
    phone.app.network(true)
    await until(
      'it is gone there too, and she is told',
      () => !phone.line('edited') && phone.text.includes('messages was deleted before your change arrived'),
    )
    is((await w.messages()).length, 0, 'the messages')

    let seen = false
    new MutationObserver(() => (seen ||= bob.text.includes('never mind'))).observe(bob.doc.body, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    alice.app.network(false)
    await alice.write('never mind')
    await alice.press('Unsend', 'never mind')
    await until('it is gone here', () => !alice.line('never mind'))
    await alice.write('this instead')
    alice.app.network(true)
    await until('Bob has the other', () => bob.line('this instead'))
    is(seen, false, 'what Bob saw of it')
    for (const d of [alice, bob, phone]) await d.close()
  },
  async 'reactions: one to a person, taken back, made while away, there with an older page, and gone with the message'() {
    const w = await workspace()
    await w.say(0, 120)
    await w.react(5, 'carol')
    const [alice, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('bob-laptop').open(w.channelId)]
    await until('both show the channel', () => alice.line('line 119') && bob.line('line 119'))
    const kept = async (d: Device) =>
      (await d.app.sqlite.sql<{ n: string }>`select messageId || ' ' || userId as n from reactions order by n`).map((r) =>
        r.n.replace(`${w.channelId}-`, ''),
      )
    is([await kept(alice), (await w.reactions()).length], [[], 1], 'a reaction to a message that is not here')
    await alice.press('👍', 'line 119')
    await until(
      'Bob sees it',
      async () => bob.line('line 119')?.includes('line 119 👍') && alice.button('Take 👍 back', 'line 119'),
    )
    await alice.press('Take 👍 back', 'line 119')
    await until('it is taken back', async () => (await kept(bob)).length === 0 && (await w.reactions()).length === 1)

    // The older page has the reaction that was not here.
    while (!alice.line('line 5 ')) {
      alice.button('Older messages')?.click()
      await new Promise((r) => setTimeout(r, 100))
    }
    await until('it came with its message', () => alice.line('line 5 ')?.includes('line 5 🎉'))

    // Both react while away, to a message that is there and to one that is then deleted.
    bob.app.network(false)
    await bob.press('👍', 'line 118')
    await bob.press('👍', 'line 117')
    await until('they are shown here', async () => (await kept(bob)).length === 2)
    await alice.press('👍', 'line 117')
    await until('hers is sent', async () => (await w.reactions()).length === 2)
    await w.delete(117)
    await until('hers is gone with it', async () => !(await kept(alice)).some((k) => k.startsWith('117')))
    bob.app.network(true)
    await until('Alice sees the other', () => alice.line('line 118')?.includes('line 118 👍'))
    await until('Bob is told of the one that is gone', () => bob.text.includes('reactions was deleted before your change arrived'))
    is([await kept(bob), (await w.reactions()).map((r) => r.userId).sort()], [['118 bob'], ['bob', 'carol']], 'what is left')

    // The message is taken back by the one who wrote it. She leaves the channel, and what she had of it stays a while.
    await bob.press('Unsend', 'line 118')
    await until('it is gone with its reaction', async () => !alice.line('line 118') && (await w.reactions()).length === 1)
    is([await kept(alice), await kept(bob)], [['5 carol'], []], 'the reactions on the devices')
    await w.tell('channel', { channelId: 'random' })
    await alice.press('# random')
    await until('the other is shown', () => alice.text.includes('No messages yet'))
    is(await kept(alice), ['5 carol'], 'what is on her device')
    is((await w.reactions()).length, 1, 'those of the server')
    for (const d of [alice, bob]) await d.close()
  },
}

const searchAndAccounts: Cases = {
  async 'search: a visible message does not grant access to a hidden channel name'() {
    const w = await workspace()
    await w.tell('channel', { channelId: 'room', name: 'restricted', visibleTo: ['bob'] })
    await w.tell('say', { channelId: 'room', who: 'bob', from: 500, rows: 1 })
    const names = async (reader: string) => {
      const response = await fetch(`/server/workspaces/${w.id}/search?q=line&as=${reader}`)
      const hits = (await response.json()) as { channelName: string | null }[]
      return hits.map((hit) => hit.channelName)
    }
    is(await names('bob'), ['restricted'], 'the visible name')
    is(await names('alice'), [null], 'the hidden name')
  },
  async 'search: the server finds what this device has not, nothing of it is kept, and a result opens the channel there and reads nothing'() {
    const w = await workspace()
    await w.tell('channel', { channelId: 'random' })
    await w.say(0, 300)
    await w.tell('say', { channelId: 'random', who: 'bob', from: 500, rows: 1 })
    // The HTTP search can answer before the first workspace snapshot.
    sessionStorage.setItem('syncPaused', 'yes')
    const alice = await w
      .device('alice-laptop')
      .open()
      .finally(() => sessionStorage.removeItem('syncPaused'))
    const kept = async () => (await alice.app.sqlite.sql`select 1 from messages`).length
    let asked = 0
    const { fetch } = alice.app
    alice.app.fetch = (to, init) => (String(to).includes('/search') && asked++, fetch(to, init))
    for (const words of ['l', 'LI', 'LINE', 'LINE 12', 'LINE 123']) await alice.search(words)
    await until('it is found', () => alice.found.includes('That is all there is.'))
    is(await alice.app.sqlite.sql`select id from channels`, [], 'no channels have arrived yet')
    is(
      [alice.found, asked, await kept()],
      [['# general bob line 123', 'That is all there is.'], 1, 0],
      'what is found, how often it was asked, and what is kept',
    )
    alice.app.network(true)
    await alice.press('# general bob line 123')
    await until('the channel is shown there', () => alice.inSight('line 123') && alice.inSight('line 124'))
    await new Promise((r) => setTimeout(r, 400))
    is([alice.inSight('line 123'), await w.reads(), alice.line('New')], [true, [], undefined], 'the place, and what is read')
    // Scrolled away from, the same result brings it back.
    alice.toEnd()
    await until('the end is shown', () => alice.inSight('line 299') && !alice.inSight('line 123'))
    await alice.press('# general bob line 123')
    await until('it is shown again', () => alice.inSight('line 123'))
    // In another channel, and then back.
    await alice.search('line 500')
    await alice.press('# random bob line 500')
    await until('the other channel is shown', () => alice.inSight('line 500') && !alice.line('line 299'))
    // More than is shown.
    await alice.search('line')
    await until('there are more', () => alice.found.at(-1)?.startsWith('Only the newest'))
    is([alice.found.length, alice.found[0]], [21, '# random bob line 500'], 'the newest')
    // Deleted after it was found.
    await alice.search('line 77')
    await until('it is found', () => alice.found.includes('That is all there is.'))
    await w.delete(77)
    // It came to her device with those around line 123.
    await until(
      'it is gone from her device',
      async () => (await alice.app.sqlite.sql`select 1 from messages where body = 'line 77'`).length === 0,
    )
    await alice.press('# general bob line 77')
    await until('it is said to be gone', () => alice.text.includes('That message is not there any more'))
    await alice.close()
  },
  async "search: whether more was found than is shown is said of the server's and the device's together"() {
    const w = await workspace()
    await w.say(0, 19)
    const alice = await w.device('alice-laptop').open(w.channelId)
    await until('the channel is shown', () => alice.line('line 18'))
    const says = async (words: string, what: string) => {
      await alice.search(words)
      await until(`the server has answered: ${what}`, () => alice.found.at(-1) === what)
      return alice.found.length - 1
    }
    is(await says('line', 'That is all there is.'), 19, 'what the server has')
    // Not sent: the server goes on finding nineteen, and they are more than twenty with these.
    alice.app.network(false)
    await alice.app.sqlite.sql`update channels set name = 'renamed' where id = ${w.channelId}`
    await alice.write('line of mine 0')
    is(await says('LINE', 'That is all there is.'), 20, 'twenty, which is all that is shown')
    await until('the unsent name takes precedence over the search response', () => alice.found.includes('# renamed bob line 18'))
    for (let i = 1; i < 5; i++) await alice.write(`line of mine ${i}`)
    is(await says('Line', 'Only the newest are shown. More words find fewer.'), 20, 'twenty-four')
    is(
      alice.found.slice(0, 5).every((l) => l.includes('line of mine')),
      true,
      'those not sent, first',
    )
    // Sent, the server has them all, and says the same.
    alice.app.network(true)
    await alice.actor.waitForPendingWrites()
    is(await says('lIne', 'Only the newest are shown. More words find fewer.'), 20, 'twenty-four on the server')
    await alice.close()
  },
  async 'search with no network: what is on the device is found at once, and that it is not all is said. Who may not read it finds nothing'() {
    const w = await workspace()
    await w.say(0, 3)
    const [alice, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('bob-laptop').open(w.channelId)]
    await until('both show the channel', () => alice.line('line 2') && bob.line('line 2'))
    // Longer than a pattern of LIKE may be, with what would be wildcards in one.
    const words = '明日の会議は東京駅の近くの喫茶店で100%_開きます'
    await bob.write(`${'x'.repeat(200)}${words}`)
    await until('Alice has it', () => alice.line(words))
    await alice.search(words)
    await until('it is found, with a little of what is around it', () => alice.found.includes('That is all there is.'))
    is(alice.found[0], `# general bob ${'x'.repeat(30)}${words}`, 'the excerpt')
    await alice.search('100%線')
    await until('a sign is only a sign', () => alice.found.includes('Nothing was found.'))

    const { fetch } = alice.app
    alice.app.network(false)
    alice.app.fetch = () => Promise.reject(new Error('no network'))
    await alice.write('written on the train')
    await alice.search('on the train')
    await until('it is found before the server is asked', () => alice.found[0] === '# general alice written on the train')
    await until('it is said that this is not all', () => alice.found.at(-1)?.startsWith('Only what is on this device'))
    alice.app.network(true)
    alice.app.fetch = fetch

    // Bob blocks Alice: what he writes from then on is not for her, and the search says nothing of it.
    await bob.app.sqlite.sql`insert into blocks (workspace, blocker, blocked) values (${bob.workspace}, 'bob', 'alice')`
    await bob.actor.waitForPendingWrites()
    await bob.write('a word behind her back')
    await bob.search('behind her back')
    await until('he finds it', () => bob.found.includes('That is all there is.'))
    await alice.search('behind her back')
    await until('she does not', () => alice.found.includes('Nothing was found.'))
    // Removed, he is told nothing.
    await w.tell('remove', { who: 'bob' })
    await bob.search('line 1')
    await until('he is not answered', () => bob.found.at(-1)?.startsWith('Only what is on this device'))
    for (const d of [alice, bob]) await d.close()
  },
  async 'a build the server does not take: it says so and offers the update, after which what was written comes back to be sent'() {
    const w = await workspace()
    await w.say(0, 3)
    const alice = w.device('alice-laptop')
    sessionStorage.setItem('build', 'old')
    await alice.open(w.channelId)
    await until('it is said', () => alice.text.includes('This version of the app cannot sync'))
    await until('nothing is waited for on the screen', () => alice.text.includes('These messages are not on this device yet'))
    await alice.write('written with the old one')
    await until('it is shown', () => alice.line('written with the old one'))
    is((await w.messages()).length, 3, 'what the server has')
    // The new one is deployed, and the page is loaded again.
    sessionStorage.removeItem('build')
    const loaded = new Promise((done) => alice.frame.addEventListener('load', done, { once: true }))
    await alice.press('Update the app')
    await loaded
    await until('what the server has is shown', () => alice.line('line 2') && !alice.button('Update the app'))
    // The new contract does more than add, so what was written under the old one is hers to send.
    await until('it is said to be unsent', () =>
      alice.doc.querySelector<HTMLElement>('[role=alert]')?.innerText.includes('written with the old one'),
    )
    is((await w.messages()).length, 3, 'the messages before she says so')
    await alice.press('Try again')
    await until('it is sent', async () => (await w.messages()).some((m) => m.body === 'written with the old one'))
    await alice.close()
  },
  async 'signing out takes the database off the device, and another who signs in begins with one of their own'() {
    const w = await workspace()
    await w.say(0, 3)
    const alice = await w.device('alice-laptop').open(w.channelId)
    await until('it is shown', () => alice.line('line 2'))
    const files = async () => {
      const names: string[] = []
      for await (const name of ((await navigator.storage.getDirectory()) as unknown as { keys(): AsyncIterable<string> }).keys())
        names.push(name)
      return names.filter((name) => name.includes(alice.id))
    }
    is((await files()).length > 0, true, 'a file')
    const left = new Promise((done) => alice.frame.addEventListener('load', done, { once: true }))
    await alice.press('Sign out')
    await left
    is(await files(), [], 'the files')
    alice.frame.remove()
  },
  async 'signing out in one tab: the others show nothing of it any more, and nothing of it is on the device'() {
    const w = await workspace()
    await w.say(0, 3)
    const tabs = await together(w, 2)
    const [first, second] = tabs
    // One of them is in the middle of a write that never ends.
    void first.app.sqlite.transaction(() => new Promise(() => {})).catch(() => {})
    const left = tabs.map(leaves)
    await second.press('Sign out')
    await w.say(3, 2)
    await until('both have left', () => left.every((l) => l.done))
    is(await bytes(first.id), 0, 'what is in the files')
    for (const tab of tabs) tab.frame.remove()
  },
  async 'signing out while another tab is stopped: nothing is deleted beneath it, that is said, and it is done once the tab is gone'() {
    const w = await workspace()
    await w.say(0, 3)
    const tabs = await together(w, 2, true)
    const [stopped, second] = tabs
    const left = tabs.map(leaves)
    await second.press('Sign out')
    await until('it is said', () => second.text.includes('Close the other tabs of this app'))
    is(!!second.line('line 2'), false, 'the signing-out tab hides the old account while deletion waits')
    is(
      [left.map((l) => l.done), (await bytes(second.id)) > 0, !!stopped.line('line 2')],
      [[false, false], true, true],
      'who has left, and whether the file is there',
    )
    // It was not told. Shown again, it looks for itself.
    stopped.doc.dispatchEvent(new Event('visibilitychange'))
    await until('both have left', () => left.every((l) => l.done))
    is(await bytes(second.id), 0, 'what is in the files')
    for (const tab of tabs) tab.frame.remove()
  },
  async 'another signs in, in another tab: nothing of hers is sent as him, and it is there when she signs in again'() {
    const w = await workspace()
    await w.say(0, 3)
    const [alice] = await together(w, 1, true)
    alice.app.network(false)
    await alice.write('hers alone')
    await until('it waits', () => alice.line('hers alone')?.includes('Waiting for a connection'))
    localStorage.setItem('cookie', 'bob')
    localStorage.setItem('me', 'bob')
    const bob = await w.device('bob-laptop').open(w.channelId)
    await until('his is shown', () => bob.line('line 2'))
    is(bob.line('hers alone'), undefined, 'what he sees of it')
    // Her tab has not heard, and connects with what is now his session.
    alice.app.network(true)
    await until('she is told', () => alice.text.includes('Sign in again'))
    is((await w.messages()).length, 3, 'what was sent')
    const left = leaves(alice)
    alice.doc.dispatchEvent(new Event('visibilitychange'))
    await until('her tab has left', () => left.done)
    await bob.close()
    alice.frame.remove()
    localStorage.removeItem('cookie')
    localStorage.setItem('me', 'alice')
    const again = await w.device('alice-laptop').open(w.channelId)
    await until('it is sent, as hers', async () =>
      (await w.messages()).some((m) => m.body === 'hers alone' && m.author === 'alice'),
    )
    await again.close()
  },
}

let failed = 0
out.textContent = navigator.userAgent
const params = new URLSearchParams(location.search)
const filter = params.get('case')
const group = params.get('group')
const groups = { messages, collaboration, searchAndAccounts }
const selected = Object.entries(groups)
  .filter(([key]) => !group || key === group)
  .flatMap(([, tests]) => Object.entries(tests))
  .filter(([name]) => !filter || name.includes(filter))
if (selected.length === 0) say('No matching case')
for (const [name, run] of selected) {
  say(`run   ${name}`)
  try {
    const from = performance.now()
    await run()
    say(`ok    ${name} (${Math.round(performance.now() - from)} ms)`)
  } catch (e) {
    failed++
    const shown = [...document.querySelectorAll('iframe')]
      .map((f) => f.contentDocument?.body.innerText.slice(0, 1500))
      .join('\n=====\n')
    say(`FAIL  ${name}: ${(e as Error).message}\n${shown}`)
    document.querySelector('#devices')!.replaceChildren()
  }
}
say(!selected.length || failed ? `${failed} failed` : 'all passed')
