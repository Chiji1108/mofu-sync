import type { Mofu } from '@mofu-sync/client'
import type { SQLocal } from 'sqlocal'

// Devices side by side, each a frame with the app in it and a database of its own. What is done is done as a person does
// it, by the buttons and the boxes, and what is looked at is what is on the screen.

const out = document.querySelector('#out')!
const say = (line: string) => (out.textContent += `\n${line}`)
const until = async (what: string, test: () => unknown) => {
  for (const end = Date.now() + 15_000; !(await test()); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error(`it was waited for in vain: ${what}`)
}
const is = (found: unknown, wanted: unknown, what: string) => {
  if (JSON.stringify(found) !== JSON.stringify(wanted)) throw new Error(`${what}: ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`)
}

type App = Window & { sync: Mofu; sqlite: SQLocal; network(on: boolean, late?: number): void }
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
    await until(`${this.id} shows its workspace`, () => this.text.includes('Channels') && (!channel || this.doc.querySelector('[placeholder="A message"]')))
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
    return this.app.sync.actor(`workspaces/${this.workspace}`)
  }
  /** Every line of the channel, as it is read: `— New —` and what is missing are among them. */
  get lines() {
    return [...this.doc.querySelectorAll<HTMLElement>('section ul li')].map((li) => li.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean)
  }
  line(has: string) {
    return this.lines.find((l) => l.includes(has))
  }
  button(name: string, beside?: string) {
    const within = beside ? [...this.doc.querySelectorAll<HTMLElement>('section ul li')].find((li) => li.innerText.includes(beside)) : this.doc
    return [...(within?.querySelectorAll<HTMLElement>('button, a') ?? [])].find((b) => b.innerText.trim().startsWith(name))
  }
  async press(name: string, beside?: string) {
    await until(`${this.id} has "${name}"`, () => this.button(name, beside))
    this.button(name, beside)!.click()
  }
  /** Types into a box, and sends it. */
  async write(words: string, box = '[placeholder="A message"]') {
    await until(`${this.id} has ${box}`, () => this.doc.querySelector(box))
    const input = this.doc.querySelector<HTMLInputElement>(box)!
    Object.getOwnPropertyDescriptor((this.app as unknown as typeof globalThis).HTMLInputElement.prototype, 'value')!.set!.call(input, words)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 50))
    input.form!.requestSubmit()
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
    this.app.sync.close()
    await this.app.sqlite.destroy()
    this.frame.remove()
  }
}

/** A workspace of Alice's and Bob's, with one channel. */
async function workspace() {
  const id = crypto.randomUUID().slice(0, 8)
  const tell = (what: string, about: object = {}) => fetch(`/server/do/workspaces/${id}/${what}`, { method: 'POST', body: JSON.stringify(about) }).then((r) => r.json() as Promise<any>)
  const channelId: string = await tell('create')
  return {
    channelId, tell,
    device: (name: string) => new Device(`${id}-${name}`, id),
    say: (from: number, rows: number, who = 'bob') => tell('say', { channelId, who, from, rows }),
    delete: (line: number) => tell('delete', { channelId, from: line }),
    messages: (): Promise<{ id: string; author: string; body: string }[]> => tell('messages', { channelId }),
    reads: (): Promise<{ userId: string; readTo: number }[]> => tell('reads'),
  }
}

const tests: Record<string, () => Promise<void>> = {
  async 'from one channel to another and back: each shows its own messages, and what is written goes to the one on the screen'() {
    const w = await workspace()
    await w.tell('channel', { channelId: 'random' })
    await w.say(0, 3)
    await w.tell('say', { channelId: 'random', who: 'bob', from: 100, rows: 2 })
    const alice = await w.device('alice-laptop').open(w.channelId)
    await until('the first channel is shown', () => alice.line('line 2'))
    const { app } = alice
    for (const [name, has, not, words] of [['# random', 'line 101', 'line 2', 'in random'], ['# general', 'line 2', 'line 101', 'in general']] as const) {
      await alice.press(name)
      await until(`${name} is shown, and not the one before`, () => alice.line(has) && !alice.line(not))
      await alice.write(words)
      await until(`what was written in ${name} is sent`, () => alice.line(words) && !alice.doc.querySelector('small'))
    }
    is(alice.line('in random'), undefined, 'the other channel\'s message')
    is(alice.app === app && !!app.sync, true, 'the app is the one that was opened')
    const said = [w.channelId, 'random'].map(async (channelId) => ((await w.tell('messages', { channelId })) as { author: string; body: string }[]).filter((m) => m.author === 'alice').map((m) => m.body))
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
    await until('nothing is unread on the phone, which never opened the channel', () => phone.button('# general') && phone.unread === 0)
    const { readTo } = (await w.reads())[0]!

    await laptop.open()
    await w.say(120, 200)
    phone.focus()
    await until('the phone shows how many', () => phone.unread === 200)

    // It opens at the first that is new, with what came before it and the newest, and nothing is read by that.
    await laptop.open(w.channelId)
    await until('the new messages begin, and what is missing is said', () => laptop.lines.includes('New') && laptop.lines.includes('Messages are missing here') && laptop.line('line 319'))
    const { lines } = laptop
    const at = lines.indexOf('New')
    is([lines[at - 1]!.includes('line 119'), lines[at + 1]!.includes('line 120'), laptop.inSight('New')], [true, true, true], 'where they begin')
    const gap = lines.indexOf('Messages are missing here')
    is([lines[gap - 1]!.includes('line 169'), lines[gap + 1]!.includes('line 270')], [true, true], 'what is missing')
    await new Promise((r) => setTimeout(r, 300))
    is((await w.reads())[0]!.readTo, readTo, 'the mark of what is not yet read')

    // A device that has never been used opens there too: the mark is another's, and comes before the channel is shown from it.
    const tablet = await w.device('alice-tablet').open(w.channelId)
    await until('the tablet shows the newest', () => tablet.line('line 319'))
    await new Promise((r) => setTimeout(r, 500))
    is([tablet.lines[tablet.lines.indexOf('New') + 1]?.includes('line 120'), (await w.reads())[0]!.readTo], [true, readTo], 'where the tablet opens, and the mark')
    await tablet.close()

    // What is missing is filled in, and then there is no gap.
    // The rows and the ranges are told apart, so for a moment the button is an old one: pressed then, it asks for nothing.
    const numbers = () => laptop.lines.flatMap((l) => /line (\d+)/.exec(l)?.[1] ?? []).map(Number)
    await until('none is missing', () => {
      laptop.button('Messages are missing here')?.click()
      return numbers().every((n, i, all) => i === 0 || n === all[i - 1]! + 1)
    })
    is([numbers()[0]! < 120, numbers().at(-1)], [true, 319], 'the messages')
    await until('nothing is said to be missing', () => !laptop.button('Messages are missing here'))

    // Read to the end on one, it is read on the other, and the line stays for who is reading.
    laptop.toEnd()
    await until('the phone shows none', () => phone.unread === 0)
    is(laptop.lines.includes('New'), true, 'the line')

    // The message it was drawn above is deleted, and what comes after is read all the same.
    await w.delete(120)
    await until('it is gone', () => !laptop.line('line 120'))
    await w.say(320, 1)
    await until('the next is read', async () => laptop.line('line 320') && (await w.reads())[0]!.readTo > readTo + 201)
    for (const d of [laptop, phone]) await d.close()
  },
  async 'a read mark never moves back, and is nobody else\'s to see'() {
    const w = await workspace()
    await w.say(0, 10)
    const [laptop, phone, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('alice-phone').open(), await w.device('bob-laptop').open(w.channelId)]
    const marks = (d: Device) => d.app.sqlite.sql<{ userId: string; readTo: number }>`select userId, readTo from reads`
    await until('both have a mark', async () => (await w.reads()).length === 2)
    const high = (await w.reads()).find((r) => r.userId === 'alice')!.readTo
    await until('the phone has it', async () => (await marks(phone))[0]?.readTo === high)
    // A phone that was away writes what it knew.
    phone.app.network(false)
    await phone.app.sqlite.sql`update reads set readTo = 1`
    phone.app.network(true)
    await phone.actor.waitForPendingWrites()
    is([(await marks(phone))[0]!.readTo, (await w.reads()).find((r) => r.userId === 'alice')!.readTo], [high, high], 'the mark')
    is((await marks(bob)).map((r) => r.userId), ['bob'], 'the marks Bob has')
    // A message that is not for her is not counted.
    await bob.app.sqlite.sql`insert into blocks (workspace, blocker, blocked) values (${`workspaces/${bob.workspace}`}, 'bob', 'alice')`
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
  async 'sending: a message waits, is sent by itself, and an edit of it is another thing to wait for'() {
    const w = await workspace()
    await w.say(0, 3)
    const [alice, bob] = [await w.device('alice-laptop').open(w.channelId), await w.device('bob-laptop').open(w.channelId)]
    await until('both show the channel', () => alice.line('line 2') && bob.line('line 2'))
    const states = new Set<string>()
    new MutationObserver(() => alice.doc.querySelectorAll('small').forEach((s) => states.add(s.innerText))).observe(alice.doc.body, { childList: true, subtree: true, characterData: true })

    alice.app.network(false)
    await alice.write('first')
    await until('it waits', () => alice.line('first')?.includes('Waiting for a connection'))
    await w.say(3, 1)
    alice.app.network(true, 200)
    await until('it is sent', () => alice.line('first') && !alice.line('first')!.includes('Waiting') && !alice.line('first')!.includes('Sending') && bob.line('first'))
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
    is(alice.lines.findIndex((l) => l.includes('first, again')) < alice.lines.findIndex((l) => l.includes('second')), true, 'its place')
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
    await until('it is refused again', async () => (await alice.app.sqlite.sql`select 1 from unsaved`).length === 1 && (await alice.app.sqlite.sql`select 1 from mofu_outbox`).length === 0)
    await alice.open(w.channelId)
    await until('it is there when the app is opened again', () => alert()?.includes('Not sent'))
    await alice.press('Change')
    await alice.write('short', '[aria-label="The message"]')
    await until('Bob has it', () => bob.line('short'))
    await until('nothing is left of it', () => !alert())
    is((await w.messages()).filter((m) => m.author === 'alice').map((m) => m.body), ['short'], 'what she sent')

    // An edit: the message stays as it was, and beneath it is what she wrote.
    await alice.press('Edit', 'short')
    await alice.write(long, '[aria-label="The message"]')
    await until('the edit is refused', () => alert()?.includes('The edit was not saved'))
    is(alice.line('alice short') !== undefined, true, 'the message as it was')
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
    is([alice.doc.querySelectorAll('[role=alert]').length, alice.doc.querySelectorAll('li[role=status]').length], [1, 0], 'the copies, and what is said beside them')
    await alice.press('Drop')
    await until('it is dropped', () => !alert())

    await until('all is answered', async () => (await alice.app.sqlite.sql`select 1 from mofu_outbox`).length === 0)
    is((await w.messages()).length, 4, 'the messages')
    for (const d of [alice, bob]) await d.close()
  },
}

Object.assign(tests, {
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
    is([!!bob.line('line 2'), !!bob.line('while away'), (await w.messages()).length], [true, true, 3], 'what is kept, and what was sent')
    // It is not taken off the device before he has been asked twice.
    await bob.press('Remove from this device')
    await until('he is asked again', () => bob.button('Remove it all the same') && bob.text.includes('Some changes have not reached the server yet'))

    await w.tell('invite', { who: 'bob' })
    await bob.press('Connect again')
    await until('it was not sent, and is his to send', () => bob.doc.querySelector<HTMLElement>('[role=alert]')?.innerText.includes('Not sent: it was never sent'))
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
    await alice.app.sqlite.sql`insert into members (workspace, userId, role) values (${`workspaces/${alice.workspace}`}, 'mallory', 'member')`
    await alice.actor.waitForPendingWrites()
    is((await w.tell('members')).map((m: { userId: string }) => m.userId), ['alice'], 'the members')
    for (const d of [alice, bob]) await d.close()
  },
  async 'unsent: it goes from everyone, whatever was being done to it, and one never sent is seen by no one'() {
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
    await until('it is gone there too, and she is told', () => !phone.line('edited') && phone.text.includes('messages was deleted before your change arrived'))
    is((await w.messages()).length, 0, 'the messages')

    let seen = false
    new MutationObserver(() => (seen ||= bob.text.includes('never mind'))).observe(bob.doc.body, { childList: true, subtree: true, characterData: true })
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
  async 'signing out takes the database off the device, and another who signs in begins with one of their own'() {
    const w = await workspace()
    await w.say(0, 3)
    const alice = await w.device('alice-laptop').open(w.channelId)
    await until('it is shown', () => alice.line('line 2'))
    const files = async () => {
      const names: string[] = []
      for await (const name of (await navigator.storage.getDirectory() as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name)
      return names.filter((name) => name.includes(alice.id))
    }
    is((await files()).length > 0, true, 'a file')
    const left = new Promise((done) => alice.frame.addEventListener('load', done, { once: true }))
    await alice.press('Sign out')
    await left
    is(await files(), [], 'the files')
    alice.frame.remove()
  },
} satisfies typeof tests)

let failed = 0
out.textContent = navigator.userAgent
for (const [name, run] of Object.entries(tests)) {
  try {
    const from = performance.now()
    await run()
    say(`ok    ${name} (${Math.round(performance.now() - from)} ms)`)
  } catch (e) {
    failed++
    const shown = [...document.querySelectorAll('iframe')].map((f) => f.contentDocument?.body.innerText.slice(0, 1500)).join('\n=====\n')
    say(`FAIL  ${name}: ${(e as Error).message}\n${shown}`)
    document.querySelector('#devices')!.replaceChildren()
  }
}
say(failed ? `${failed} failed` : 'all passed')
