import { DurableObject } from 'cloudflare:workers'
import { eq } from 'drizzle-orm'
import { days, mofu } from '@mofu-sync/durable-objects'
import { myTasks } from './person-schema.ts'
import { person } from './sync.ts'
import type { WorkspaceActor } from './workspace.ts'

// A person's own sync actor: what is theirs, across every workspace.

type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

export class PersonActor extends DurableObject<Env> {
  mofu = mofu(this.ctx, {
    definition: person,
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

  // Called by a workspace when a task of this person's changed. One at a time for each, so that no older answer follows a newer.
  pull(workspace: string): Promise<void> {
    const before = this.pulling.get(workspace) ?? Promise.resolve()
    const pull = before.catch(() => {}).then(() => this.take(workspace))
    this.pulling.set(workspace, pull)
    return pull
  }
  private pulling = new Map<string, Promise<void>>()

  // What the workspace has takes the place of what is held of it. Only what differs is written, and sent to devices.
  private async take(workspace: string) {
    const theirs = await this.env.WORKSPACES.getByName(workspace).tasksOf(this.ctx.id.name!.slice('people/'.length))
    this.mofu.transaction(() => {
      const held = new Map(
        this.mofu.db.select().from(myTasks).where(eq(myTasks.workspace, workspace)).all().map((t) => [t.taskId, t]),
      )
      for (const { id: taskId, title, done } of theirs) {
        const was = held.get(taskId)
        if (!was) this.mofu.insert(myTasks, { workspace, taskId, title, done })
        else if (was.title !== title || was.done !== done) this.mofu.update(myTasks, { workspace, taskId }, { title, done })
        held.delete(taskId)
      }
      for (const taskId of held.keys()) this.mofu.delete(myTasks, { workspace, taskId })
    })
  }
}
