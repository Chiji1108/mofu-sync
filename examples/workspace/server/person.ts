import { DurableObject } from 'cloudflare:workers'
import { and, eq } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { days, mofu } from '@mofu-sync/durable-objects'
import type { WorkspaceActor } from './workspace.ts'

// A person's own sync actor: what is theirs, across every workspace.

export const myTasks = sqliteTable(
  'my_tasks',
  {
    workspace: text().notNull(),
    taskId: text().notNull(),
    title: text().notNull(),
    done: integer({ mode: 'boolean' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspace, t.taskId] })],
)

// Not synced: how far this actor has taken each workspace's tasks.
export const takenFrom = sqliteTable('taken_from', {
  workspace: text().primaryKey(),
  version: integer().notNull(),
})

const schema = { myTasks, takenFrom }
type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

export class PersonActor extends DurableObject<Env> {
  mofu = mofu(this.ctx, {
    schema,
    forgetDeletesAfter: days(90),
    // Named people/<user id>: only that person connects, and only to read.
    connect: (identity) => (`people/${identity}` === this.ctx.id.name ? 'read' : null),
    tables: { myTasks: {} },
  })

  // The person's device connects here as it does to a workspace.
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

  // Called by a workspace when a task of this person's changed.
  async pull(workspace: string) {
    const from = this.taken(workspace)
    const actor = this.env.WORKSPACES.get(this.env.WORKSPACES.idFromName(workspace))
    const news = await actor.tasksSince(from)
    this.mofu.transaction(() => {
      // Two pulls may overlap; the one that finishes last may be the older.
      if (news.version <= this.taken(workspace)) return
      // The whole, not what follows: what it does not hold is gone.
      if (news.restart) for (const held of this.held(workspace)) this.mofu.delete(myTasks, held)
      for (const c of news.changes) {
        if (c.table !== 'tasks') continue
        const key = { workspace, taskId: c.row.id }
        const mine = c.kind !== 'delete' && `people/${c.row.assignee}` === this.ctx.id.name
        if (this.has(key)) {
          if (mine) this.mofu.update(myTasks, key, { title: c.row.title, done: c.row.done })
          else this.mofu.delete(myTasks, key)
        } else if (mine) this.mofu.insert(myTasks, { ...key, title: c.row.title, done: c.row.done })
      }
      this.db.insert(takenFrom).values({ workspace, version: news.version })
        .onConflictDoUpdate({ target: takenFrom.workspace, set: { version: news.version } }).run()
    })
  }

  private db = this.mofu.db
  private taken = (workspace: string) =>
    this.db.select().from(takenFrom).where(eq(takenFrom.workspace, workspace)).get()?.version ?? 0
  private held = (workspace: string) =>
    this.db.select({ workspace: myTasks.workspace, taskId: myTasks.taskId }).from(myTasks).where(eq(myTasks.workspace, workspace)).all()
  private has = (key: { workspace: string; taskId: string }) =>
    !!this.db.select().from(myTasks).where(and(eq(myTasks.workspace, key.workspace), eq(myTasks.taskId, key.taskId))).get()
}
