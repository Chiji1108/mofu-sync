// Scenes for the documentation: a few short histories as lists of steps,
// and what the actor and each device hold after any list of steps. The
// site runs this file in the browser
// (website/src/components/simulators/sync.tsx): a reader steps through a
// history, or makes their own, and what they see is what the model does.
// The tests run the same model with steps chosen at random.
//
// The model's table `t` stands for the example app's tasks: column `a`
// (rule: last) for the title, `b` (rule: reject) for who it is assigned
// to, and the counter `n` for votes. Its table `m` stands for messages,
// in a partition for each channel and two to a page, and `c` for the
// reactions that follow a message.
//
// What the site is given is not the model's own state but what an observer
// of it would see (packages/inspection): tables of rows under the example
// app's names, and events.
//
// The world has three devices. Alice has the first and Bob the third,
// which makes them two identities; the second is never used.

import type { Event, Notice, Snapshot, Table } from '../../inspection/src/index.ts'
import type { Db, Op, Rec, OperationOutcome } from './model.ts'
import { sees } from './model.ts'
import { World, type Step } from './world.ts'

export type Frame = { label: string; note: string; steps: Step[] }
export type Kind = 'tasks' | 'notes' | 'chat' | 'blocking' | 'restore' | 'downstream'
export type Scene = { id: string; kind: Kind; frames: Frame[] }
export type Person = 'Alice' | 'Bob'

const titles = ['', 'Write the brief', 'Draft the brief', 'Outline the brief']
const people = ['no one', 'Alice', 'Bob']
/** Lines of a task's notes. The document is the set of them. */
const notes = ['', 'Ask legal', 'Two pages at most', 'Due Friday', 'Use the new logo', 'Send to Dana', 'Print one copy']
const names: Person[] = ['Alice', 'Bob']
export const channels = ['design', 'random']
const key = 'task'
/** Which device is whose, and which identity. */
const d = (who: Person) => (who === 'Alice' ? 0 : 2)
const identity = (who: Person) => (who === 'Alice' ? 1 : 2)

const number = (k: string) => Number(k.slice(1))
/** The model's tables, under the names the example app gives them. */
const tables = (db: Db): Table[] => [
  {
    name: 'tasks',
    rows: [...db.t].map(([k, row]) => ({
      key: k,
      values: { title: titles[row.a.value!]!, assignee: people[row.b.value!]!, votes: row.n, notes: row.doc.map((x) => notes[x]!) },
    })),
  },
  {
    name: 'messages',
    rows: [...db.m]
      .sort(([x], [y]) => number(x) - number(y))
      .map(([k, row]) => ({ key: k, values: { channel: row.partition!, excluded: names.filter((who) => !sees(row.visibility, identity(who))) } })),
  },
  { name: 'reactions', rows: [...db.c].map(([k, row]) => ({ key: k, values: { message: row.parent!.key } })) },
]
const named = { t: 'tasks', m: 'messages', c: 'reactions' }

const words = (op: Op): string => {
  if (op.table === 'm') return op.kind === 'insert' ? `insert message ${number(op.key)} in #${op.partition}` : `${op.kind} message ${number(op.key)}`
  if (op.table === 'c') return op.kind === 'insert' ? `insert a reaction to message ${number(op.parent!.key)}` : `${op.kind} a reaction`
  switch (op.kind) {
    case 'insert': return `insert "${titles[op.a]}"`
    case 'set': return op.col === 'a' ? `set title to "${titles[op.value!]}", made on version ${op.base}` : `assign to ${people[op.value!]}, made on version ${op.base}`
    case 'add': return `add ${op.amount} to votes`
    case 'elements': return `put in ${op.added.length}, take out ${op.removed.length}`
    case 'merge': return `add to the notes: ${op.payload.map((x) => notes[x]).join(', ')}`
    case 'restart': return `restart ${op.col}`
    case 'delete': return 'delete'
  }
}

const record = (r: Rec): string =>
  r.kind === 'entry' ? `the changes from version ${r.before} to ${r.version}` : r.kind === 'born' ? 'an actor not heard from before' : `nothing kept of versions ${r.before} to ${r.version}`

const toldWords = { rejected: 'not saved: someone else assigned it first', gone: 'the task was deleted before the change arrived', removed: 'may not have been saved', reset: 'not synced: the workspace was restored' }
/** What an app is told of an operation, where it is told anything: one that was applied is not spoken of. */
const notice = (t: OperationOutcome): Notice[] => (t === 'applied' ? [] : [{ outcome: t, text: toldWords[t] }])

/** Run steps through the model, from nothing. */
const run = (steps: Step[]) => {
  const w = new World(3)
  for (const s of steps) w.step(s)
  return w
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`

const writes = ['insert', 'set', 'add', 'merge', 'delete']

/**
 * What an observer saw happen, in order, in the steps after the first
 * `since` of them: the messages read at the other end of a socket, and
 * what was done where no message is. Nothing here is the protocol's: it
 * watches the model while it runs.
 */
export function events(steps: Step[], since: number): Event[] {
  const w = run(steps.slice(0, since))
  const out: Event[] = []
  for (const s of steps.slice(since)) {
    const before = names.map((name) => {
      const dev = w.devices[d(name)]!
      return { open: w.socks[d(name)]!.open, logged: dev.logged().length, told: dev.told.length }
    })
    const version = w.actor.version
    const who = 'd' in s ? names.find((name) => d(name) === s.d) : undefined
    const sock = who && w.socks[d(who)]!
    const up = sock && sock.open && s.do === 'actorReads' ? sock.up[0] : undefined
    const down = sock && sock.open && s.do === 'deviceReads' ? sock.down[0] : undefined
    w.step(s)

    if (who && up) {
      const to = { kind: 'message' as const, from: who, to: 'server' }
      if (up.type === 'hello') out.push({ ...to, what: 'hello', text: up.cursor === null ? 'hello · holds nothing' : `hello · has up to version ${up.cursor}` })
      else if (up.type === 'push') out.push({ ...to, what: 'push', text: up.ops.length === 1 ? words(up.ops[0]!) : count(up.ops.length, 'change') })
      else if (up.type === 'ask') out.push({ ...to, what: 'ask', text: up.partition ? `rows of #${up.partition}` : 'one row' })
      else out.push({ ...to, what: 'said', text: 'said, not stored' })
    }
    if (who && down) {
      const to = { kind: 'message' as const, from: 'server', to: who }
      if (down.type === 'welcome') out.push({ ...to, what: 'welcome', text: down.fullResync ? 'welcome · start over' : 'welcome' })
      else if (down.type === 'line') {
        // What a line was to the device is told by what it did there: a
        // line repeats word of a batch the device has long since dropped.
        const dev = w.devices[d(who)]!
        const was = before[names.indexOf(who)]!
        const refused = dev.told.slice(was.told).some(([, t]) => t === 'rejected' || t === 'gone')
        const what = refused ? 'refused' : dev.logged().length < was.logged ? 'confirmed' : 'changes'
        if (what !== 'changes' || down.changes.length > 0)
          out.push({ ...to, what, text: `${what === 'refused' ? 'not saved' : what === 'confirmed' ? 'saved' : count(down.changes.length, 'change')} · version ${down.version}` })
      } else if (down.type === 'page') out.push({ ...to, what: 'rows', text: count(down.rows.length, 'row') })
      else out.push({ ...to, what: 'said', text: 'said, not stored' })
    }

    if (w.actor.version > version) out.push({ kind: 'applied', actor: 'server', version: w.actor.version })
    names.forEach((name, i) => {
      const dev = w.devices[d(name)]!
      const was = before[i]!
      const open = w.socks[d(name)]!.open
      if (open !== was.open) out.push({ kind: open ? 'connected' : 'disconnected', device: name })
      if (name === who && writes.includes(s.do) && dev.logged().length > was.logged) out.push({ kind: 'wrote', device: name, text: words(dev.logged().at(-1)!) })
      for (const [, t] of dev.told.slice(was.told)) for (const n of notice(t)) out.push({ kind: 'told', device: name, ...n })
    })
  }
  return out
}

/** What an observer sees held, after the steps. */
export function inspect(steps: Step[]): Snapshot {
  const w = run(steps)
  return {
    actors: [{ id: 'server', version: w.actor.version, epoch: w.epoch, copy: w.actorCopy?.version ?? null, tables: tables(w.actor.db), delivered: w.stream.map(record) }],
    readers: [{ id: 'reader', reached: w.reader.reached, tables: tables(w.reader.db) }],
    devices: names.map((name) => {
      const dev = w.devices[d(name)]!
      return {
        id: name,
        connection: w.socks[d(name)]!.open ? ('open' as const) : ('closed' as const),
        // The model can be asked anything. A device observed from its server could not be.
        local: {
          cursor: dev.cursor,
          tables: tables(dev.visible()),
          confirmed: tables(dev.confirmed),
          outbox: dev.logged().map((op) => ({ table: named[op.table], key: op.key, text: words(op) })),
          holding: channels
            .filter((c) => dev.wanted.has(c))
            .map((c) => ({ table: 'messages', partition: c, fromTheFirst: (dev.ranges.get(c) ?? []).some((r) => r.after === 0 && r.through === null) })),
          notices: dev.told.flatMap(([, t]) => notice(t)),
        },
      }
    }),
    diagnostics: [...w.problems, ...w.check()],
  }
}

// ---- what a person can do, as steps ----

const repeat = (n: number, step: Step): Step[] => Array.from({ length: n }, () => step)
/** The device sends its outbox and asks for what it wants, and the actor reads everything it has been sent. */
const send = (who: Person): Step[] => [{ do: 'push', d: d(who) }, ...repeat(4, { do: 'actorReads', d: d(who) })]
/** The actor reads what the device said; the device reads everything that has come down. */
const receive = (who: Person): Step[] => [...repeat(4, { do: 'actorReads', d: d(who) }), ...repeat(8, { do: 'deviceReads', d: d(who) })]
/** Everything that can be delivered is: a step for a device that is not connected does nothing. */
const deliver: Step[] = [...receive('Alice'), ...receive('Bob'), ...send('Alice'), ...send('Bob'), ...receive('Alice'), ...receive('Bob')]
const message = { table: 'm' as const, a: 0, b: 0, n: 0, doc: [], parentKey: '' }

export const act = {
  add: (who: Person, title = 1): Step[] => [{ do: 'insert', d: d(who), table: 't', key, bad: false, a: title, b: 0, n: 0, doc: [], partition: 'x', parentKey: key, exclude: [] }],
  rename: (who: Person, title: number): Step[] => [{ do: 'set', d: d(who), table: 't', key, col: 'a', value: title, bad: false }],
  assign: (who: Person, to: Person): Step[] => [{ do: 'set', d: d(who), table: 't', key, col: 'b', value: people.indexOf(to), bad: false }],
  vote: (who: Person): Step[] => [{ do: 'add', d: d(who), table: 't', key, amount: 1, bad: false }],
  /** Write a line into the task's notes. */
  note: (who: Person, line: number): Step[] => [{ do: 'merge', d: d(who), table: 't', key, payload: [line], bad: false }],
  remove: (who: Person): Step[] => [{ do: 'delete', d: d(who), table: 't', key, bad: false }],
  online: (who: Person): Step[] => [{ do: 'connect', d: d(who) }],
  offline: (who: Person): Step[] => [{ do: 'disconnect', d: d(who) }],
  /** Hold a channel: its newest page now, and what is written from here on. */
  open: (who: Person, channel: string): Step[] => [{ do: 'want', d: d(who), partition: channel }],
  leave: (who: Person, channel: string): Step[] => [{ do: 'unwant', d: d(who), partition: channel }],
  /** Ask for the page before the oldest held. */
  older: (who: Person, channel: string): Step[] => [{ do: 'older', d: d(who), partition: channel }, ...receive(who)],
  /** Write message `n` in a channel, excluding whoever is named. */
  say: (who: Person, channel: string, n: number, excluded: Person[] = []): Step[] => [
    { do: 'insert', d: d(who), ...message, key: `m${n}`, bad: false, partition: channel, exclude: excluded.map(identity) },
  ],
  react: (who: Person, to: string): Step[] => [
    { do: 'insert', d: d(who), table: 'c', key: `r${number(to)}${who}`, bad: false, a: 0, b: 0, n: 0, doc: [], partition: '', parentKey: to, exclude: [] },
  ],
  /** Messages already in a channel, written by the server. */
  history: (channel: string, from: number, count: number): Step[] =>
    Array.from({ length: count }, (_, i): Step => ({ do: 'serverInsert', ...message, key: `m${from + i}`, partition: channel, exclude: [] })),
  /** A copy of the actor is taken; later, the actor is restored to it. */
  copy: (): Step[] => [{ do: 'actorBackup' }],
  restore: (): Step[] => [{ do: 'actorRestore' }],
  /** The actor delivers downstream what it has not yet. The call may store everything and the answer be lost. */
  deliverDownstream: (heard = true): Step[] => [{ do: 'deliverDownstream', outcome: heard ? 'stored' : 'unknown' }],
  /** The reader reads everything that is waiting. */
  read: (): Step[] => repeat(8, { do: 'read', i: 0 }),
  send,
  receive,
  deliver,
}

/** The title after this one, for a reader's own rename. */
/** A line of notes the task does not hold yet, by its place in the list, or 0 when it holds them all. */
export const nextNote = (held: string[]) => Math.max(0, notes.findIndex((line, i) => i > 0 && !held.includes(line)))
export const nextTitle = (title: string) => (titles.indexOf(title) % 3) + 1

class Telling {
  steps: Step[] = []
  frames: Frame[] = []

  /** Mark what everything holds now. */
  frame(label: string, note: string) {
    this.frames.push({ label, note, steps: [...this.steps] })
    return this
  }
  private then(steps: Step[]) {
    this.steps.push(...steps)
    return this
  }
  add(who: Person, title: number) { return this.then(act.add(who, title)) }
  rename(who: Person, title: number) { return this.then(act.rename(who, title)) }
  assign(who: Person, to: Person) { return this.then(act.assign(who, to)) }
  vote(who: Person) { return this.then(act.vote(who)) }
  note(who: Person, line: number) { return this.then(act.note(who, line)) }
  remove(who: Person) { return this.then(act.remove(who)) }
  online(who: Person) { return this.then(act.online(who)) }
  offline(who: Person) { return this.then(act.offline(who)) }
  send(who: Person) { return this.then(send(who)) }
  receive(who: Person) { return this.then(receive(who)) }
  open(who: Person, channel: string) { return this.then([...act.open(who, channel), ...deliver]) }
  leave(who: Person, channel: string) { return this.then(act.leave(who, channel)) }
  older(who: Person, channel: string) { return this.then(act.older(who, channel)) }
  say(who: Person, channel: string, n: number, excluded: Person[] = []) { return this.then([...act.say(who, channel, n, excluded), ...deliver]) }
  react(who: Person, to: string) { return this.then([...act.react(who, to), ...deliver]) }
  history(channel: string, from: number, count: number) { return this.then(act.history(channel, from, count)) }
  copy() { return this.then(act.copy()) }
  restore() { return this.then(act.restore()) }
  deliverDownstream(heard = true) { return this.then(act.deliverDownstream(heard)) }
  read() { return this.then(act.read()) }
  /** Both devices connected, with nothing in flight. */
  both() {
    return this.online('Alice').receive('Alice').online('Bob').receive('Bob')
  }
  /** A task everyone has, to start from. */
  start() {
    return this.both().add('Alice', 1).send('Alice').receive('Alice').receive('Bob')
  }
  end(id: string, kind: Kind = 'tasks'): Scene {
    return { id, kind, frames: this.frames }
  }
}

export const scenes: Scene[] = [
  new Telling()
    .start()
    .note('Alice', 1)
    .send('Alice')
    .receive('Alice')
    .receive('Bob')
    .frame('All in sync', 'Both devices have the task, and its notes hold one line.')
    .offline('Alice')
    .offline('Bob')
    .note('Alice', 2)
    .note('Bob', 3)
    .frame('Both write, apart', 'Each has written a line into the notes. Each sees the confirmed notes with their own line on top, and the line waits in the outbox.')
    .online('Bob')
    .receive('Bob')
    .send('Bob')
    .receive('Bob')
    .frame('Bob reconnects', 'What he sends is his line, not the notes whole. The server merges it in.')
    .online('Alice')
    .receive('Alice')
    .frame('Alice reconnects', 'She is sent Bob\'s line and merges it into the confirmed notes. Her own line is still on top: nothing was set over anything.')
    .send('Alice')
    .receive('Alice')
    .receive('Bob')
    .frame('Sent', 'The server merges her line in and sends it to Bob. Both hold all three. Nothing was in conflict, so no one is told anything.')
    .end('notes', 'notes'),

  new Telling()
    .both()
    .frame('Before', 'Two devices, both connected, and no tasks.')
    .add('Alice', 1)
    .frame('Alice adds a task', 'Her table has the row at once. The outbox holds the insert: the server has not seen it.')
    .send('Alice')
    .frame('Sent', 'The server has applied it and given it a version. Alice has not heard yet, so the insert is still in her outbox.')
    .receive('Alice')
    .receive('Bob')
    .frame('Down the line', 'The change comes down to both. Alice drops the insert from her outbox; Bob writes the row into his table.')
    .end('first-sync'),

  new Telling()
    .start()
    .frame('All in sync', 'Both devices have the task, confirmed.')
    .offline('Alice')
    .rename('Alice', 2)
    .frame('Alice edits offline', 'Her table shows the new title. The confirmed row still has the old one, and the edit waits in the outbox.')
    .assign('Bob', 'Bob')
    .send('Bob')
    .receive('Bob')
    .frame('Meanwhile, Bob', 'Bob, online, assigns the task to himself. The server has it. Alice knows nothing of it.')
    .online('Alice')
    .receive('Alice')
    .frame('Alice reconnects', 'She takes what she missed into the confirmed row, and her table is worked out again: Bob\'s assignment and her title, together.')
    .send('Alice')
    .receive('Alice')
    .receive('Bob')
    .frame('Confirmed', 'Her edit is sent, applied, and comes back down. The outbox is empty, and everyone holds the same task.')
    .end('offline-edit'),

  new Telling()
    .start()
    .offline('Alice')
    .offline('Bob')
    .frame('Before', 'Both have the task, and both go offline.')
    .assign('Alice', 'Alice')
    .vote('Alice')
    .assign('Bob', 'Bob')
    .vote('Bob')
    .frame('Both edit', 'Each assigns the task to themself and votes. Each sees their own edit.')
    .online('Alice')
    .receive('Alice')
    .send('Alice')
    .receive('Alice')
    .frame('Alice arrives first', 'No one had changed the assignee since she saw it, so hers is written. Her vote is added.')
    .online('Bob')
    .receive('Bob')
    .frame('Bob reconnects', 'He takes what he missed into his confirmed row. His table still shows himself: his device does not know how the server resolves the column, so it shows what he wrote. His vote is still his to send.')
    .send('Bob')
    .receive('Bob')
    .receive('Alice')
    .frame('Bob is told', 'The column rejects on a conflict, and the assignee changed since he saw it: the server refuses his assignment and adds his vote. He is told the assignment was not saved, and his table shows Alice; the votes are two.')
    .end('edit-together'),

  new Telling()
    .start()
    .offline('Alice')
    .rename('Alice', 3)
    .frame('Alice edits offline', 'She renames the task. The edit waits in her outbox.')
    .remove('Bob')
    .send('Bob')
    .receive('Bob')
    .frame('Bob deletes it', 'Bob, online, deletes the task. The server has no such row now.')
    .online('Alice')
    .receive('Alice')
    .frame('Alice reconnects', 'The delete arrives in her confirmed rows. Her edit names a row that is gone, so it does nothing: the task leaves her table. The edit is still in the outbox, to be answered.')
    .send('Alice')
    .receive('Alice')
    .frame('Alice is told', 'The server says the row was gone. The edit leaves the outbox, and the app is told.')
    .end('edit-deleted'),

  new Telling()
    .both()
    .open('Alice', 'design')
    .open('Alice', 'random')
    .open('Bob', 'design')
    .frame('Before', 'Alice has both channels open. Bob has only #design.')
    .say('Alice', 'design', 1)
    .frame('A message in #design', 'Both hold #design, so it goes down both lines.')
    .say('Alice', 'random', 2)
    .frame('A message in #random', 'The server has it. Bob does not hold #random, so nothing is sent to him.')
    .open('Bob', 'random')
    .frame('Bob opens #random', 'His device asks for the channel and is given its newest page. From here on he is sent what is written there.')
    .leave('Bob', 'design')
    .frame('Bob leaves #design', 'The rows leave his device. Nothing is said to the server, and nothing is deleted there.')
    .end('channels', 'chat'),

  new Telling()
    .history('design', 1, 5)
    .both()
    .frame('Before', 'Five messages are in #design. Bob has not opened it, and holds none.')
    .open('Bob', 'design')
    .frame('Bob opens it', 'He is given the newest page. In this model a page is two messages; the example app asks for fifty.')
    .older('Bob', 'design')
    .frame('He scrolls up', 'The page before the oldest he holds.')
    .older('Bob', 'design')
    .frame('And again', 'The last message arrives, and with it the word that this is the first: there is nothing older to ask for.')
    .open('Alice', 'design')
    .say('Alice', 'design', 6)
    .frame('A new message', 'What is written from here on comes down by itself. Alice, who had just opened the channel, holds its newest page and the message written since.')
    .end('pages', 'chat'),

  new Telling()
    .history('design', 1, 3)
    .both()
    .open('Bob', 'design')
    .open('Alice', 'design')
    .older('Alice', 'design')
    .frame('Before', 'Alice holds all three messages. Bob holds the newest two.')
    .react('Alice', 'm3')
    .frame('A reaction to message 3', 'Bob holds message 3, so the reaction that follows it is sent to him.')
    .react('Alice', 'm1')
    .frame('A reaction to message 1', 'Bob does not hold message 1. The reaction is not sent to him.')
    .older('Bob', 'design')
    .frame('Bob scrolls up', 'Message 1 arrives, and its reaction with it.')
    .end('reactions', 'chat'),

  new Telling()
    .both()
    .open('Alice', 'design')
    .open('Bob', 'design')
    .frame('Before', 'Both have #design open. Alice has blocked Bob.')
    .say('Alice', 'design', 1, ['Bob'])
    .frame('Alice writes', 'The server holds the message and whom it excludes. It is not sent down Bob\'s line.')
    .say('Bob', 'design', 2)
    .frame('Bob writes', 'Alice blocked Bob, and not the other way: his message reaches her.')
    .leave('Bob', 'design')
    .open('Bob', 'design')
    .frame('Bob opens the channel again', 'A page is made for whoever asks. Message 1 is not in his.')
    .end('blocked', 'blocking'),

  new Telling()
    .start()
    .frame('All in sync', 'Both devices have the task.')
    .copy()
    .frame('A copy is taken', 'The workspace as it stands at version 1. Nothing else changes.')
    .rename('Bob', 2)
    .send('Bob')
    .receive('Bob')
    .receive('Alice')
    .offline('Alice')
    .vote('Alice')
    .frame('Work goes on', 'Bob renames the task, and everyone has the new title. Then Alice, offline, votes: the vote waits in her outbox.')
    .restore()
    .frame('Restored', 'The epoch is raised first, then the actor goes back to the copy. Every socket is closed. The devices still hold what they had.')
    .online('Bob')
    .receive('Bob')
    .frame('Bob reconnects', 'It is another epoch, so what he holds is not from this actor: he takes the workspace whole. His rename came after the copy and is gone.')
    .online('Alice')
    .receive('Alice')
    .send('Alice')
    .receive('Alice')
    .receive('Bob')
    .frame('Alice reconnects', 'She takes it whole too. Her vote was made on the actor as it was, and this is another: it leaves her outbox and is handed to her app, which may make it again.')
    .end('restored', 'restore'),

  new Telling()
    .both()
    .frame('Before', 'A workspace with no tasks. Nothing has been delivered downstream, and the reader holds nothing.')
    .add('Alice', 1)
    .send('Alice')
    .receive('Alice')
    .receive('Bob')
    .frame('A task is added', 'The actor committed it and told the devices. Nothing downstream has heard: delivery downstream comes after, and nothing waits for it.')
    .deliverDownstream()
    .frame('Delivered downstream', 'The actor delivers its entries downstream, and first says that it is an actor not heard from before.')
    .read()
    .frame('The reader reads', 'For an actor it has not heard from, the reader asks for all it holds. From then on it applies entries in order.')
    .rename('Bob', 2)
    .send('Bob')
    .receive('Bob')
    .receive('Alice')
    .deliverDownstream(false)
    .frame('The answer is lost', 'The rename is delivered downstream and stored, but the actor never hears so.')
    .deliverDownstream()
    .frame('Delivered downstream again', 'Not knowing, the actor delivers the same entry again. Two copies wait.')
    .read()
    .frame('Read once', 'Each entry says which version it follows. The second copy follows a version the reader is already past, and is passed over.')
    .end('delivered-downstream', 'downstream'),
]
