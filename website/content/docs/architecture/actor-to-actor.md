---
title: From one sync actor to another
---

Some rows of one sync actor must show in another: a person's shifts in
their group's table. What to show, and in what form, is the app's rule.
Getting it there without loss, and without doing it twice, is the same
problem as syncing a device, and the same answer serves: the receiver
remembers how far it has taken, and asks for what came after.

1. A change commits in the person's sync actor. Mofu tells the app's
   function, and then notes the version it has told. The note is what
   makes the telling sure: when the sync actor next wakes and its version
   is past the note, Mofu tells again. So the function may be called twice
   for one change, and never not at all.
2. The app tells each group's sync actor concerned that there is news,
   and notes in a table of its own which of them it has yet to reach. An
   alarm tries those again.
3. The group's sync actor asks the person's for everything after the
   version it last took.
4. The app makes of it what the group should hold and writes that through
   Mofu, together with the new version it has taken, in one transaction.
   The group's devices receive it like any change.

In [the example app](/docs/architecture/example) it runs from a workspace
to a person: each person's own sync actor holds the tasks that are theirs,
from every workspace.

> **Proposed API.** This code shows how it is meant to read. It is taken
> from [the example app](/docs/architecture/example), and may change before
> the first release ([Packages](/docs/architecture/packages#the-proposed-api)).

```ts title="server/workspace.ts"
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
```

```ts title="server/person.ts"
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
      const mine = c.kind !== 'delete' && c.row.assignee === this.ctx.id.name
      if (this.has(key)) {
        if (mine) this.mofu.update(myTasks, key, { title: c.row.title, done: c.row.done })
        else this.mofu.delete(myTasks, key)
      } else if (mine) this.mofu.insert(myTasks, { ...key, title: c.row.title, done: c.row.done })
    }
    this.db.insert(takenFrom).values({ workspace, version: news.version })
      .onConflictDoUpdate({ target: takenFrom.workspace, set: { version: news.version } }).run()
  })
}
```

Nothing is lost if a step fails: the group asks again from the version it
holds, and taking the same changes twice writes the same rows. A version
older than the changes the person's sync actor still keeps
([Conflict resolution](/docs/architecture/conflicts)) is answered with everything, as a device would be. Such an answer says
so (`restart`) and carries no deletes: the group removes every row it took
from that person which the answer does not hold, in the same transaction.

Mofu does not copy tables between sync actors by itself. A copy that is
"these rows, for as long as that is shared" is a condition, and conditions
are the app's ([Partial sync](/docs/architecture/partial-sync)).

Where the device can do it, it may be simpler there. A device is connected
to the person's sync actor and the group's alike, so the app can write the
person's row and the group's copy in one local transaction, and Mofu syncs
each to its own sync actor. That works offline and needs no call between
actors. It does not cover changes made on the server, nor a device running
an older app.
