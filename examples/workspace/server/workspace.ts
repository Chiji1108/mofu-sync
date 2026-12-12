import { DurableObject } from 'cloudflare:workers'
import { eq } from 'drizzle-orm'
import { counter, days, mofu, paged, reject, type Changes, type Db } from '@mofu-sync/durable-objects'
import { k2, type Stream } from '@mofu-sync/k2'
import { r2 } from '@mofu-sync/r2'
import { yjs } from '@mofu-sync/yjs'
import * as schema from './schema.ts'
import { members, tasks } from './schema.ts'
import type { PersonActor } from './person.ts'

type Identity = string // a user id

const roleOf = (db: Db<typeof schema>, identity: Identity) =>
  db.select().from(members).where(eq(members.userId, identity)).get()?.role

declare function blockedBy(db: Db<typeof schema>, identity: Identity): Identity[]
type Env = { COPIES: R2Bucket; CHANGES: Stream; PEOPLE: DurableObjectNamespace<PersonActor> }

export class WorkspaceActor extends DurableObject<Env> {
  mofu = mofu<typeof schema, Identity>(this.ctx, {
    schema,
    forgetDeletesAfter: days(90), // or "never"
    connect: (identity, db) => (roleOf(db, identity) ? 'write' : null),
    changed: (changes) => this.tellAssignees(changes), // after each commit
    use: [r2({ bucket: this.env.COPIES }), k2({ stream: this.env.CHANGES })],
    passedOn: {
      // Where someone is and whether they are typing: small, and not shown to those they blocked.
      presence: (identity, value, db) => {
        if ((JSON.stringify(value) ?? '').length > 500) return reject('a presence is small')
        return { keptFrom: blockedBy(db, identity) }
      },
    },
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
          done: { conflict: (held, arriving) => held || arriving }, // once done, done
          notes: yjs(), // edits by two people merge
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

  // Tell each person whose tasks changed that there is something to take.
  tellAssignees(changes: Changes<typeof schema>) {
    for (const c of changes.changes) {
      if (c.table !== 'tasks') continue
      // Whoever has the task, and whoever had it until this change.
      for (const name of new Set([c.row.assignee, c.kind === 'update' ? c.was.assignee : null])) {
        if (!name) continue
        const person = this.env.PEOPLE.get(this.env.PEOPLE.idFromName(name))
        this.ctx.waitUntil(person.pull(this.ctx.id.name!))
      }
    }
  }

  // Called by a person's actor: the tasks changed after a version.
  tasksSince(version: number) {
    return this.mofu.since(version, { tables: [tasks] })
  }

  // The app's own write: called by a scheduled job, or by another actor.
  closeVoting(taskId: string) {
    this.mofu.update(tasks, { id: taskId }, { title: 'Closed' })
    this.mofu.add(tasks, { id: taskId }, { votes: 1 })
  }
}
