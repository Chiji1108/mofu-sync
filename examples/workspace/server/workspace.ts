import { derived } from '@mofu-sync/derived'
import {
  actor,
  add,
  arrival,
  isVisibleTo,
  memberOf,
  reject,
  resolve,
  sql,
  SyncActor,
  type Changes,
  type Db,
  type Stream,
} from '@mofu-sync/durable-objects'
import { blocks, channels, members, messages, reads, tasks, unreads, workspace } from './schema.ts'
import type { PersonActor } from './person.ts'
import { assigned } from './sync.ts'

const roleOf = (db: Db, identity: string) => db.from(members).where({ userId: identity }).first()?.role

// Those this person has blocked. What they write, and where they are, is hidden from them.
const blockedBy = (db: Db, identity: string) =>
  db
    .from(blocks)
    .where({ blocker: identity })
    .all()
    .map((b) => b.blocked)

// How many messages of a channel each member has not read, for the list of channels: those that came after the one they read to,
// that are not their own and that they are sent. A row for each member and channel, written again as any of these changes.
export const kept = derived(workspace, (d) => [
  d.materialize({
    into: unreads,
    // The rows a change is counted in.
    touched: {
      messages: (row, db) =>
        db
          .from(members)
          .all()
          .map(({ userId }) => ({ channelId: row.channelId, userId })),
      reads: (row) => [{ channelId: row.channelId, userId: row.userId }],
      members: (row, db) =>
        db
          .from(channels)
          .all()
          .map(({ id }) => ({ channelId: id, userId: row.userId })),
      channels: (row, db) =>
        db
          .from(members)
          .all()
          .map(({ userId }) => ({ channelId: row.id, userId })),
    },
    // One row, whole. No row for whoever is not a member, or for a channel that is not there.
    row: ({ channelId, userId }, db) => {
      if (!roleOf(db, userId) || !db.from(channels).where({ id: channelId }).first()) return
      const readTo = db.from(reads).where({ channelId, userId }).first()?.readTo ?? 0
      const unread = db
        .from(messages)
        .where({ channelId })
        .where(arrival(messages).gt(readTo))
        .where(messages.c.author.ne(userId))
        .where(isVisibleTo(messages, userId))
        .count()
      return { unread }
    },
    visibility: ({ userId }) => ({ visibleTo: [userId] }),
    all(db) {
      const people = db.from(members).all()
      return db
        .from(channels)
        .all()
        .flatMap((c) => people.map((m) => ({ channelId: c.id, userId: m.userId })))
    },
  }),
])

type Env = { CHANGES: Stream; PEOPLE: DurableObjectNamespace<PersonActor>; FILES: R2Bucket }

export class WorkspaceActor extends SyncActor<Env> {
  mofu = actor(this.ctx, workspace, {
    resolutions: {
      tasks: { assignee: resolve.rejectConflict(), done: resolve.any() },
      reads: { readTo: resolve.max() },
    },
    // Whoever has a row in `members`, for as long as it is there.
    connect: memberOf(members.c.userId),
    writes: {
      members: 'server', // by `invite` and `remove`
      channels: 'anyone',
      tasks: 'anyone',
      messages: ({ identity, before, after }, db) => {
        if (before && before.author !== identity) return reject("a message is its author's")
        if (!after) return
        if (after.author !== identity) return reject('a message is written under your own name')
        if (after.body.length > 4000) return reject('a message has at most 4,000 characters')
        // Whom it is hidden from is said where the row is made: those the author blocked never get it.
        return { values: { body: after.body.trim() }, hiddenFrom: before ? undefined : blockedBy(db, identity) }
      },
      reactions: ({ identity, before, after }) => {
        if ((after ?? before)!.userId !== identity) return reject('a reaction is your own')
      },
      files: ({ identity, before, after }, db) => {
        const message = db
          .from(messages)
          .where({ id: (after ?? before)!.messageId })
          .first()
        if (message?.author !== identity) return reject("a file is its message's author's")
      },
      blocks: ({ identity, before, after }) => {
        if ((after ?? before)!.blocker !== identity) return reject('a block is your own')
        if (!before) return { visibleTo: [identity] }
      },
      reads: ({ identity, before, after }) => {
        if ((after ?? before)!.userId !== identity) return reject('how far someone has read is their own to say')
        if (!before) return { visibleTo: [identity] }
      },
      unreads: 'server', // by `kept`
    },
    relay: {
      // Where someone is and whether they are typing: small, and not shown to those they blocked.
      presence: (identity, value, db) => {
        if ((JSON.stringify(value) ?? '').length > 500) return reject('a presence is small')
        return { hiddenFrom: blockedBy(db, identity) }
      },
    },
    // What is worked out from the rows, written in the transaction of each change.
    writers: [kept],
    onChange: (changes) => this.celebrate(changes),
    // Each member's tasks are kept in their own actor too.
    copies: [assigned.with(this.env.PEOPLE)],
    // Photos, videos and documents: the Worker passes the bytes to R2 and from it.
    attachments: { bucket: this.env.FILES, maxBytes: 2 * 1024 ** 3 },
    // For the search across workspaces. The sync needs none of it.
    downstream: { stream: this.env.CHANGES, tables: { members: true, messages: true } },
  })

  // Called by the Worker when a workspace is made: its first member, and a channel to start in.
  create(owner: string) {
    if (this.mofu.db.from(members).first()) return
    this.mofu.transaction(() => {
      this.mofu.insert(members, { userId: owner, role: 'owner' })
      // An id of its own: a device holds many workspaces in one table.
      this.mofu.insert(channels, { id: crypto.randomUUID(), name: 'general' })
    })
  }

  // Called by the Worker, with who asks. Whoever is in already stays as they are.
  invite(by: string, userId: string) {
    const { db } = this.mofu
    if (roleOf(db, by) !== 'owner') return false
    if (!roleOf(db, userId)) this.mofu.insert(members, { userId, role: 'member' })
    return true
  }

  // With the row goes the connection of whoever it was.
  remove(by: string, userId: string) {
    const { db } = this.mofu
    if (roleOf(db, by) !== 'owner' || roleOf(db, userId) === 'owner') return false
    if (roleOf(db, userId)) this.mofu.delete(members, { userId })
    return true
  }

  // A task that has just been finished is cheered by whoever is connected.
  celebrate(changes: Changes<typeof workspace>) {
    for (const c of changes.changes) {
      if (c.table === 'tasks' && c.kind === 'update' && c.row.done && c.was.done === false) {
        this.mofu.broadcast({ kind: 'celebrate', taskId: c.row.id })
      }
    }
  }

  // The newest messages with these words in them, and a little of each. Those that exclude whoever asks are not among them,
  // and whoever is not a member is told nothing. Every message is read once for it.
  search(reader: string, words: string) {
    const { db } = this.mofu
    if (!roleOf(db, reader)) return null
    const at = sql<number>`instr(lower(${messages.c.body}), lower(${words}))`
    const hits = db
      .from(messages)
      .where(isVisibleTo(messages, reader))
      .where(sql<boolean>`${at} > 0`)
      .orderBy(arrival(messages).desc())
      .limit(21)
      .select({
        id: messages.c.id,
        channelId: messages.c.channelId,
        author: messages.c.author,
        excerpt: sql<string>`substr(${messages.c.body}, max(1, ${at} - 30), 120)`,
        arrival: arrival(messages),
      })
      .all()
    // An HTTP search can finish before the first channel snapshot. Resolve
    // the visible names for this page in one query, in the same actor turn.
    if (!hits.length) return []
    const ids = [...new Set(hits.map((hit) => hit.channelId))]
    const visible = db.from(channels).where(channels.c.id.oneOf(ids)).where(isVisibleTo(channels, reader)).all()
    const names = new Map(visible.map((channel) => [channel.id, channel.name]))
    return hits.map((hit) => ({ ...hit, channelName: names.get(hit.channelId) ?? null }))
  }

  // The app's own write: called by a scheduled job, or by another actor.
  closeVoting(taskId: string) {
    this.mofu.update(tasks, { id: taskId }, { title: 'Closed', votes: add(1) })
  }

  // Votes begin again at 0: a vote cast before this, on a device still offline, is not counted.
  restartVoting(taskId: string) {
    this.mofu.reset(tasks, { id: taskId }, { votes: 0 })
  }
}
