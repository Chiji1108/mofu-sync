import { DurableObject } from 'cloudflare:workers'
import { and, count, desc, eq, gt, lte, ne, sql } from 'drizzle-orm'
import { arrival, days, hours, mofu, reject, visibleTo, type Changes, type Db } from '@mofu-sync/durable-objects'
import { k2, type Stream } from '@mofu-sync/k2'
import { attachments } from '@mofu-sync/r2'
import * as schema from './schema.ts'
import { blocks, channels, members, messages, reads, tasks, tell } from './schema.ts'
import type { PersonActor } from './person.ts'
import { workspace } from './sync.ts'

type Identity = string // a user id

const roleOf = (db: Db<typeof schema>, identity: Identity) =>
  db.select().from(members).where(eq(members.userId, identity)).get()?.role

// Those this person has blocked. What they write, and where they are, excludes them.
const blockedBy = (db: Db<typeof schema>, identity: Identity) =>
  db.select().from(blocks).where(eq(blocks.blocker, identity)).all().map((b) => b.blocked)
type Env = {
  CHANGES: Stream
  PEOPLE: DurableObjectNamespace<PersonActor>
  FILES: R2Bucket
}

export class WorkspaceActor extends DurableObject<Env> {
  mofu = mofu<typeof schema, Identity>(this.ctx, {
    // What this actor and its devices agree on (sync.ts).
    definition: workspace,
    tombstoneRetention: days(90), // or "never"
    pageSize: { messages: 50 },
    // For each transaction, as its last part.
    changed: (changes) => {
      this.noteAssignees(changes)
      this.celebrate(changes)
    },
    // For the search across workspaces. The sync needs none of it.
    downstream: { to: k2(this.env.CHANGES), tables: { members: true, messages: true } },
    // Photos, videos and documents: the Worker passes the bytes to R2 and from it, and never through this actor.
    attachments: {
      store: attachments({ bucket: this.env.FILES }),
      maxBytes: 2 * 1024 ** 3,
      // A file no row references for an hour is released, and its bytes are deleted 30 days later.
      releaseAfter: hours(1),
    },
    // What only the server decides.
    policy: {
      // A row keeps its `arrival` while its role changes, and one made again has another: so it names which time they were let in.
      connect: (identity, db) => {
        const member = db.select({ since: arrival(members) }).from(members).where(eq(members.userId, identity)).get()
        return member ? { access: 'write', membership: String(member.since) } : null
      },
      write: {
        // Who is in the workspace is changed on the server (`invite`, `remove`), and no device writes it.
        members: () => reject('members are changed on the server'),
        messages: ({ identity, before, after }, db) => {
          if (before && before.author !== identity) return reject('a message is its author\'s')
          if (!after) return
          if (after.author !== identity) return reject('a message is written under your own name')
          if (after.body.length > 4000) return reject('a message has at most 4,000 characters')
          return {
            values: { body: after.body.trim() },
            // Said where the row is made: those the author blocked never get it.
            exclude: before ? undefined : blockedBy(db, identity),
          }
        },
        reactions: ({ identity, before, after }) => {
          if (before && before.userId !== identity) return reject('a reaction is your own')
          if (after && after.userId !== identity) return reject('a reaction is your own')
        },
        files: ({ identity, before, after }, db) => {
          const messageId = (after ?? before)!.messageId
          const message = db.select().from(messages).where(eq(messages.id, messageId)).get()
          if (message?.author !== identity) return reject('a file is its message\'s author\'s')
        },
        blocks: ({ identity, before, after }) => {
          if (before && before.blocker !== identity) return reject('a block is your own')
          if (after && after.blocker !== identity) return reject('a block is your own')
          // A block is sent to the one who made it, and to no one else.
          if (!before && after) return { include: [identity] }
        },
        reads: ({ identity, before, after }) => {
          if ((after ?? before)!.userId !== identity) return reject('how far someone has read is their own to say')
          // Sent to their own devices, and to no one else.
          if (!before && after) return { include: [identity] }
        },
      },
      passedOn: {
        // Where someone is and whether they are typing: small, and not shown to those they blocked.
        presence: (identity, value, db) => {
          if ((JSON.stringify(value) ?? '').length > 500) return reject('a presence is small')
          return { exclude: blockedBy(db, identity) }
        },
      },
    },
  })

  fetch(request: Request) {
    return this.mofu.fetch(request)
  }
  webSocketMessage(ws: WebSocket, message: ArrayBuffer | string) {
    this.mofu.webSocketMessage(ws, message)
  }
  webSocketClose(ws: WebSocket) {
    this.mofu.webSocketClose(ws)
  }
  async alarm() {
    await this.mofu.alarm()
    await this.tellPeople()
  }

  // Called by the Worker when a workspace is made: its first member, and a channel to start in.
  create(owner: Identity) {
    if (this.mofu.db.select().from(members).get()) return
    this.mofu.transaction(() => {
      this.mofu.insert(members, { userId: owner, role: 'owner' })
      // An id of its own: a device holds many workspaces in one table.
      this.mofu.insert(channels, { id: crypto.randomUUID(), name: 'general' })
    })
  }

  // Called by the Worker, with who asks. Whoever is in already stays as they are.
  invite(by: Identity, userId: Identity) {
    const { db } = this.mofu
    if (roleOf(db, by) !== 'owner') return false
    if (!roleOf(db, userId)) this.mofu.insert(members, { userId, role: 'member' })
    return true
  }

  // The row goes and whoever it was is closed as one: a failure in between keeps neither, or both.
  remove(by: Identity, userId: Identity) {
    const { db } = this.mofu
    if (roleOf(db, by) !== 'owner' || roleOf(db, userId) === 'owner') return false
    this.mofu.transaction(() => {
      if (roleOf(db, userId)) this.mofu.delete(members, { userId })
      this.mofu.recheck(userId)
    })
    return true
  }

  // A task that has just been finished is cheered by whoever is connected.
  celebrate(changes: Changes<typeof schema>) {
    for (const c of changes.changes) {
      if (c.table === 'tasks' && c.kind === 'update' && c.row.done && c.was.done === false) {
        this.mofu.broadcast({ kind: 'celebrate', taskId: c.row.id })
      }
    }
  }

  // Whose own actor has something to take is noted in the transaction of the change, so none is forgotten.
  noteAssignees({ version, changes }: Changes<typeof schema>) {
    const { db } = this.mofu
    const note = (person: string) =>
      db.insert(tell).values({ person, version }).onConflictDoUpdate({ target: tell.person, set: { version } }).run()
    for (const c of changes) {
      // Whoever has the task, and whoever had it until this change.
      if (c.table === 'tasks') for (const p of [c.row.assignee, c.kind === 'update' ? c.was.assignee : null]) if (p) note(p)
      // Whoever comes or goes.
      if (c.table === 'members') note(c.row.userId)
    }
    this.ctx.waitUntil(this.tellPeople())
  }

  // Each takes their tasks whole. What was noted meanwhile is of a later version, and stays noted.
  async tellPeople() {
    const { db } = this.mofu
    for (const { person, version } of db.select().from(tell).all()) {
      try {
        await this.env.PEOPLE.getByName(`people/${person}`).pull(this.ctx.id.name!)
        db.delete(tell).where(and(eq(tell.person, person), lte(tell.version, version))).run()
      } catch {
        await this.wakeBy(Date.now() + 60_000)
      }
    }
  }

  // The one alarm is Mofu's too: it is only ever brought forward.
  private async wakeBy(at: number) {
    const set = await this.ctx.storage.getAlarm()
    if (set === null || at < set) await this.ctx.storage.setAlarm(at)
  }

  // Called by a person's actor: the tasks that are theirs, all of them.
  tasksOf(person: Identity) {
    const { db } = this.mofu
    if (!roleOf(db, person)) return []
    return db.select({ id: tasks.id, title: tasks.title, done: tasks.done }).from(tasks).where(eq(tasks.assignee, person)).all()
  }

  // Called for the app's own list of workspaces (workspaces.ts).
  tellAgain() {
    this.mofu.tellAgain()
  }
  end() {
    this.mofu.end()
  }

  // How many messages of a channel came after the one this person has read to,
  // for the badge of a notification. Those that exclude them are not counted:
  // their devices were never sent them.
  unread(channelId: string, reader: Identity, readTo: number) {
    const { db } = this.mofu
    return db.select({ unread: count() }).from(messages).where(and(
      eq(messages.channelId, channelId),
      gt(arrival(messages), readTo),
      ne(messages.author, reader),
      visibleTo(messages, reader),
    )).get()!.unread
  }

  // The same for every channel, for the list of them. Whoever is not a member is told nothing.
  unreadIn(reader: Identity) {
    const { db } = this.mofu
    if (!roleOf(db, reader)) return null
    const marks = new Map(db.select().from(reads).where(eq(reads.userId, reader)).all().map((r) => [r.channelId, r.readTo]))
    return Object.fromEntries(
      db.select().from(channels).all().map(({ id }) => [id, this.unread(id, reader, marks.get(id) ?? 0)]),
    )
  }

  // The newest messages with these words in them, and a little of each. Those that exclude whoever asks are not among them,
  // and whoever is not a member is told nothing. Every message is read once for it.
  search(reader: Identity, words: string) {
    const { db } = this.mofu
    if (!roleOf(db, reader)) return null
    // Not LIKE, whose pattern may have 50 bytes here: 16 characters of Japanese.
    const at = sql<number>`instr(lower(${messages.body}), lower(${words}))`
    return db
      .select({
        id: messages.id,
        channelId: messages.channelId,
        author: messages.author,
        excerpt: sql<string>`substr(${messages.body}, max(1, ${at} - 30), 120)`,
        arrival: arrival(messages),
      })
      .from(messages)
      .where(and(gt(at, 0), visibleTo(messages, reader)))
      .orderBy(desc(arrival(messages)))
      .limit(21) // one more than is shown, which says that there are more
      .all()
  }

  // The app's own write: called by a scheduled job, or by another actor.
  closeVoting(taskId: string) {
    this.mofu.update(tasks, { id: taskId }, { title: 'Closed' })
    this.mofu.add(tasks, { id: taskId }, { votes: 1 })
  }

  // Votes begin again at 0: a vote cast before this, on a device still offline, is not counted.
  restartVoting(taskId: string) {
    this.mofu.restartColumns(tasks, { id: taskId }, { votes: 0 })
  }
}
