import { DurableObject } from 'cloudflare:workers'
import { and, eq } from 'drizzle-orm'
import { d1 } from '@mofu-sync/d1'
import { actor, days, mofu, type ActorVersion } from '@mofu-sync/durable-objects'
import { myTasks, takenFrom } from './person-schema.ts'
import { person } from './sync.ts'
import type { WorkspaceActor } from './workspace.ts'

// A person's own sync actor: what is theirs, across every workspace.

type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor>; CONTROL: D1Database }

// A restored workspace goes on from an earlier version, under a greater epoch.
const later = (a: ActorVersion, b: ActorVersion | null) =>
  !b || a.epoch > b.epoch || (a.epoch === b.epoch && a.version > b.version)

export class PersonActor extends DurableObject<Env> {
  mofu = mofu(this.ctx, {
    definition: person,
    changeLogRetention: days(30),
    tombstoneRetention: days(90),
    policy: {
      // Named people/<user id>: only that person connects, and only to read.
      connect: (identity) => (`people/${identity}` === this.ctx.id.name ? 'read' : null),
    },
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
    // Reached this way it is told its epoch, and so knows if it was restored.
    const source = await actor({ actors: this.env.WORKSPACES, name: workspace, control: d1(this.env.CONTROL) })
    const news = await source.tasksSince(this.taken(workspace))
    this.mofu.transaction(() => {
      // Two pulls may overlap; the one that finishes last may be the older.
      if (!later(news, this.taken(workspace))) return
      // The whole, not what follows: what it does not hold is gone.
      if (news.fullResync) for (const held of this.held(workspace)) this.mofu.delete(myTasks, held)
      for (const c of news.changes) {
        if (c.table !== 'tasks') continue
        const key = { workspace, taskId: c.row.id }
        const mine = c.kind !== 'delete' && `people/${c.row.assignee}` === this.ctx.id.name
        if (this.has(key)) {
          if (mine) this.mofu.update(myTasks, key, { title: c.row.title, done: c.row.done })
          else this.mofu.delete(myTasks, key)
        } else if (mine) this.mofu.insert(myTasks, { ...key, title: c.row.title, done: c.row.done })
      }
      const at = { epoch: news.epoch, version: news.version }
      this.db.insert(takenFrom).values({ workspace, ...at })
        .onConflictDoUpdate({ target: takenFrom.workspace, set: at }).run()
    })
  }

  private db = this.mofu.db
  private taken = (workspace: string) =>
    this.db.select({ epoch: takenFrom.epoch, version: takenFrom.version }).from(takenFrom)
      .where(eq(takenFrom.workspace, workspace)).get() ?? null
  private held = (workspace: string) =>
    this.db.select({ workspace: myTasks.workspace, taskId: myTasks.taskId }).from(myTasks).where(eq(myTasks.workspace, workspace)).all()
  private has = (key: { workspace: string; taskId: string }) =>
    !!this.db.select().from(myTasks).where(and(eq(myTasks.workspace, key.workspace), eq(myTasks.taskId, key.taskId))).get()
}
