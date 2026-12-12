import { DurableObject } from 'cloudflare:workers'
import { eq } from 'drizzle-orm'
import { counter, days, mofu, paged, reject, type Db } from '@mofu-sync/durable-objects'
import * as schema from './schema.ts'
import { members, tasks } from './schema.ts'

type Identity = string // a user id

const roleOf = (db: Db<typeof schema>, identity: Identity) =>
  db.select().from(members).where(eq(members.userId, identity)).get()?.role

declare function blockedBy(db: Db<typeof schema>, identity: Identity): Identity[]
declare function mergeNotes(held: string | null, arriving: string | null): string | null
declare function tellOthers(changes: { version: number }): void

export class WorkspaceActor extends DurableObject {
  mofu = mofu<typeof schema, Identity>(this.ctx, {
    schema,
    forgetDeletesAfter: days(90), // or "never"
    connect: (identity, db) => (roleOf(db, identity) ? 'write' : null),
    changed: (changes) => tellOthers(changes), // after each commit
    tables: {
      members: {
        write: (identity, _change, db) => {
          if (roleOf(db, identity) !== 'owner') return reject('only an owner changes the members')
        },
      },
      channels: {},
      tasks: {
        columns: {
          assignee: { conflict: 'reject' },
          notes: { conflict: mergeNotes },
          votes: counter(),
        },
      },
      messages: {
        partitionBy: 'channelId',
        sync: paged({ pageSize: 50 }),
        write: (identity, change, db) => {
          if (change.kind !== 'insert') return
          if (change.values.author !== identity) return reject('a message is written under your own name')
          return {
            values: { body: change.values.body.slice(0, 4000) },
            keptFrom: blockedBy(db, identity),
          }
        },
      },
      reactions: {
        goesWith: { table: 'messages', by: ['messageId'] },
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
  alarm() {
    return this.mofu.alarm()
  }

  // The app's own write: called by a scheduled job, or by another actor.
  closeVoting(taskId: string) {
    this.mofu.update(tasks, { id: taskId }, { title: 'Closed' })
    this.mofu.add(tasks, { id: taskId }, { votes: 1 })
  }
}
