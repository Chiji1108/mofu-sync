import { and, count, eq, gt, ne } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/durable-sqlite/migrator'
import { arrival, isVisibleTo, memberOf, mofu, reject, SyncActor, type Changes, type Db } from '@mofu-sync/durable-objects'
import migrations from '../../../../examples/workspace/server/drizzle/workspace/migrations.js'
import { blocks, channels, members, messages, reactions, reads, tasks } from '../../../../examples/workspace/server/schema.ts'
import { derived } from '../../src/index.ts'
import type { PersonActor } from './person.ts'
import { assigned, reactionCounts, unreads, workspace } from './sync.ts'

type Schema = typeof workspace.schema
const roleOf = (db: Db<Schema>, identity: string) => db.select().from(members).where(eq(members.userId, identity)).get()?.role
const blockedBy = (db: Db<Schema>, identity: string) => db.select().from(blocks).where(eq(blocks.blocker, identity)).all().map((b) => b.blocked)

export const kept = derived(workspace, (d) => [
  d.aggregate({ from: reactions, into: reactionCounts, groupBy: { messageId: reactions.messageId, emoji: reactions.emoji }, values: { count: count() } }),
  // For the list of channels: the messages after the one this member read to, that are not their own and that they are sent.
  d.materialize({
    into: unreads,
    touched: {
      messages: (row, db) => db.select().from(members).all().map(({ userId }) => ({ channelId: row.channelId, userId })),
      reads: (row) => [{ channelId: row.channelId, userId: row.userId }],
      members: (row, db) => db.select().from(channels).all().map(({ id }) => ({ channelId: id, userId: row.userId })),
      channels: (row, db) => db.select().from(members).all().map(({ userId }) => ({ channelId: row.id, userId })),
    },
    row: ({ channelId, userId }, db) => {
      if (!roleOf(db, userId) || !db.select().from(channels).where(eq(channels.id, channelId)).get()) return
      const readTo = db.select().from(reads).where(and(eq(reads.channelId, channelId), eq(reads.userId, userId))).get()?.readTo ?? 0
      return db.select({ unread: count() }).from(messages).where(and(eq(messages.channelId, channelId), gt(arrival(messages), readTo), ne(messages.author, userId), isVisibleTo(messages, userId))).get()!
    },
    visibility: ({ userId }) => ({ visibleTo: [userId] }),
    all: (db) => db.select({ channelId: channels.id, userId: members.userId }).from(channels).crossJoin(members).all(),
  }),
])

type Env = { PEOPLE: DurableObjectNamespace<PersonActor> }

export class WorkspaceActor extends SyncActor<Env> {
  mofu = mofu(this.ctx, {
    definition: workspace,
    migrate: async (db) => {
      await migrate(db, migrations)
      // In the example these are a migration of Drizzle's, as its other tables are.
      this.ctx.storage.sql.exec('create table if not exists reaction_counts (messageId text not null, emoji text not null, count integer not null, primary key (messageId, emoji))')
      this.ctx.storage.sql.exec('create table if not exists unreads (channelId text not null, userId text not null, unread integer not null, primary key (channelId, userId))')
    },
    connect: memberOf(members.userId),
    write: {
      members: 'server',
      channels: 'anyone',
      tasks: 'anyone',
      messages: ({ identity, before, after }, db) => {
        if (before && before.author !== identity) return reject('a message is its author\'s')
        if (!after) return
        if (after.author !== identity) return reject('a message is written under your own name')
        if (after.body.length > 4000) return reject('a message has at most 4,000 characters')
        return { values: { body: after.body.trim() }, hiddenFrom: before ? undefined : blockedBy(db, identity) }
      },
      reactions: ({ identity, before, after }) => {
        if ((after ?? before)!.userId !== identity) return reject('a reaction is your own')
      },
      files: ({ identity, before, after }, db) => {
        const message = db.select().from(messages).where(eq(messages.id, (after ?? before)!.messageId)).get()
        if (message?.author !== identity) return reject('a file is its message\'s author\'s')
      },
      blocks: ({ identity, before, after }) => {
        if ((after ?? before)!.blocker !== identity) return reject('a block is your own')
        if (!before) return { visibleTo: [identity] }
      },
      reads: ({ identity, before, after }) => {
        if ((after ?? before)!.userId !== identity) return reject('how far someone has read is their own to say')
        if (!before) return { visibleTo: [identity] }
      },
      reactionCounts: 'server',
      unreads: 'server',
    },
    relay: {
      presence: (identity, value, db) => {
        if ((JSON.stringify(value) ?? '').length > 500) return reject('a presence is small')
        return { hiddenFrom: blockedBy(db, identity) }
      },
    },
    // What is worked out is written first, and `write` says `'server'` of its tables, or the actor does not start.
    writers: [kept],
    onChange: (changes) => this.celebrate(changes),
    // Each member's tasks are kept in their own actor too.
    copies: [assigned.with(this.env.PEOPLE)],
  })

  create(owner: string) {
    if (this.mofu.db.select().from(members).get()) return
    this.mofu.transaction(() => {
      this.mofu.insert(members, { userId: owner, role: 'owner' })
      this.mofu.insert(channels, { id: crypto.randomUUID(), name: 'general' })
    })
  }

  invite(by: string, userId: string) {
    const { db } = this.mofu
    if (roleOf(db, by) !== 'owner') return false
    if (!roleOf(db, userId)) this.mofu.insert(members, { userId, role: 'member' })
    return true
  }

  remove(by: string, userId: string) {
    const { db } = this.mofu
    if (roleOf(db, by) !== 'owner' || roleOf(db, userId) === 'owner') return false
    if (roleOf(db, userId)) this.mofu.delete(members, { userId })
    return true
  }

  celebrate(changes: Changes<typeof workspace>) {
    for (const c of changes.changes) {
      if (c.table === 'tasks' && c.kind === 'update' && c.row.done && c.was.done === false) {
        this.mofu.broadcast({ kind: 'celebrate', taskId: c.row.id })
      }
    }
  }
}
