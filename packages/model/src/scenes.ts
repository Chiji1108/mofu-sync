// Scenes for the documentation: a few short histories as lists of steps,
// and what the actor and each device hold after any list of steps. The
// site runs this file in the browser
// (website/src/components/mdx/sync-steps.tsx): a reader steps through a
// history, or makes their own, and what they see is what the model does.
// The tests run the same model with steps chosen at random.
//
// The model's table `t` stands for the example app's tasks: column `a`
// (rule: last) for the title, `b` (rule: reject) for who it is assigned
// to, and the counter `n` for votes.

import type { Op, Rows } from './model.ts'
import { World, type Step } from './world.ts'

export type TaskRow = { title: string; assignee: string; votes: number }
export type DeviceView = {
  name: Person
  online: boolean
  /** The version up to which it has everything. */
  cursor: number | null
  /** What the app's table holds: the confirmed rows with the log applied. */
  sees: TaskRow[]
  confirmed: TaskRow[]
  log: string[]
  told: string[]
}
export type View = {
  server: { version: number; rows: TaskRow[] }
  devices: DeviceView[]
  /** What the model's own checks found wrong. Empty, unless a rule is broken. */
  problems: string[]
}
export type Frame = { label: string; note: string; steps: Step[] }
export type Scene = { id: string; frames: Frame[] }
export type Person = 'Alice' | 'Bob'

const titles = ['', 'Write the brief', 'Draft the brief', 'Outline the brief']
const people = ['no one', 'Alice', 'Bob']
const names: Person[] = ['Alice', 'Bob']
const key = 'task'
const d = (who: Person) => names.indexOf(who)

const rows = (r: Rows): TaskRow[] => [...r.values()].map((row) => ({ title: titles[row.a.value]!, assignee: people[row.b.value]!, votes: row.n }))

const words = (op: Op): string => {
  switch (op.kind) {
    case 'insert': return `insert "${titles[op.a]}"`
    case 'set': return op.col === 'a' ? `set title to "${titles[op.value]}", made on version ${op.base}` : `assign to ${people[op.value]}, made on version ${op.base}`
    case 'add': return `add ${op.amount} to votes`
    case 'delete': return 'delete'
  }
}

const toldWords = { applied: '', rejected: 'not saved: someone else assigned it first', gone: 'the task was deleted before the change arrived', removed: 'may not have been saved' }

/** Run steps through the model, from nothing. */
const run = (steps: Step[]) => {
  const w = new World(2)
  for (const s of steps) w.step(s)
  return w
}

/** What everything holds after these steps. */
export function view(steps: Step[]): View {
  const w = run(steps)
  return {
    server: { version: w.actor.version, rows: rows(w.actor.db.t) },
    devices: w.devices.map((dev, i) => ({
      name: names[i]!,
      online: w.socks[i]!.open,
      cursor: dev.cursor,
      sees: rows(dev.visible().t),
      confirmed: rows(dev.confirmed.t),
      log: dev.log.map(words),
      told: dev.told.map(([, t]) => toldWords[t]).filter(Boolean),
    })),
    problems: [...w.problems, ...w.check()],
  }
}

// ---- what a person can do, as steps ----

const repeat = (n: number, step: Step): Step[] => Array.from({ length: n }, () => step)
/** The device sends its log, and the actor reads everything it has been sent. */
const send = (who: Person): Step[] => [{ do: 'push', d: d(who) }, ...repeat(4, { do: 'actorReads', d: d(who) })]
/** The actor reads what the device said; the device reads everything that has come down. */
const receive = (who: Person): Step[] => [...repeat(4, { do: 'actorReads', d: d(who) }), ...repeat(8, { do: 'deviceReads', d: d(who) })]
/** Everything that can be delivered is: a step for a device that is not connected does nothing. */
const deliver: Step[] = [...receive('Alice'), ...receive('Bob'), ...send('Alice'), ...send('Bob'), ...receive('Alice'), ...receive('Bob')]

export const act = {
  add: (who: Person, title = 1): Step[] => [{ do: 'insert', d: d(who), table: 't', key, bad: false, a: title, b: 0, n: 0, part: 'x', parentKey: key, keep: [] }],
  rename: (who: Person, title: number): Step[] => [{ do: 'set', d: d(who), table: 't', key, col: 'a', value: title, bad: false }],
  assign: (who: Person, to: Person): Step[] => [{ do: 'set', d: d(who), table: 't', key, col: 'b', value: people.indexOf(to), bad: false }],
  vote: (who: Person): Step[] => [{ do: 'add', d: d(who), table: 't', key, amount: 1, bad: false }],
  remove: (who: Person): Step[] => [{ do: 'delete', d: d(who), table: 't', key, bad: false }],
  online: (who: Person): Step[] => [{ do: 'connect', d: d(who) }],
  offline: (who: Person): Step[] => [{ do: 'disconnect', d: d(who) }],
  send,
  receive,
  deliver,
}

/** The title after this one, for a reader's own rename. */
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
  remove(who: Person) { return this.then(act.remove(who)) }
  online(who: Person) { return this.then(act.online(who)) }
  offline(who: Person) { return this.then(act.offline(who)) }
  send(who: Person) { return this.then(send(who)) }
  receive(who: Person) { return this.then(receive(who)) }
  /** Both devices connected, with nothing in flight. */
  both() {
    return this.online('Alice').receive('Alice').online('Bob').receive('Bob')
  }
  /** A task everyone has, to start from. */
  start() {
    return this.both().add('Alice', 1).send('Alice').receive('Alice').receive('Bob')
  }
  end(id: string): Scene {
    return { id, frames: this.frames }
  }
}

export const scenes: Scene[] = [
  new Telling()
    .both()
    .frame('Before', 'Two devices, both connected, and no tasks.')
    .add('Alice', 1)
    .frame('Alice adds a task', 'Her table has the row at once. The log holds the insert: the server has not seen it.')
    .send('Alice')
    .frame('Sent', 'The server has applied it and given it a version. Alice has not heard yet, so the insert is still in her log.')
    .receive('Alice')
    .receive('Bob')
    .frame('Down the line', 'The change comes down to both. Alice drops the insert from her log; Bob writes the row into his table.')
    .end('first-sync'),

  new Telling()
    .start()
    .frame('Before', 'Both devices have the task, confirmed.')
    .offline('Alice')
    .rename('Alice', 2)
    .frame('Alice edits offline', 'Her table shows the new title. The confirmed row still has the old one, and the edit waits in the log.')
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
    .frame('Confirmed', 'Her edit is sent, applied, and comes back down. The log is empty, and everyone holds the same task.')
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
    .frame('Bob reconnects', 'He takes what he missed. His table already shows what the server will decide: the assignee changed since he saw it, and the rule is reject, so Alice stays. His vote is still his to send.')
    .send('Bob')
    .receive('Bob')
    .receive('Alice')
    .frame('Bob is told', 'The server refuses his assignment and adds his vote. He is told the assignment was not saved; the votes are two.')
    .end('edit-together'),

  new Telling()
    .start()
    .offline('Alice')
    .rename('Alice', 3)
    .frame('Alice edits offline', 'She renames the task. The edit waits in her log.')
    .remove('Bob')
    .send('Bob')
    .receive('Bob')
    .frame('Bob deletes it', 'Bob, online, deletes the task. The server has no such row now.')
    .online('Alice')
    .receive('Alice')
    .frame('Alice reconnects', 'The delete arrives in her confirmed rows. Her edit names a row that is gone, so it does nothing: the task leaves her table. The edit is still in the log, to be answered.')
    .send('Alice')
    .receive('Alice')
    .frame('Alice is told', 'The server says the row was gone. The edit leaves the log, and the app is told.')
    .end('edit-deleted'),
]
