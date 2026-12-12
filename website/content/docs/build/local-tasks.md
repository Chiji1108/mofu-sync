---
title: 1. Tasks kept on the device
description: A list of tasks in the browser's own SQLite, with no server and nothing of Mofu's.
---

> **Proposed API.** Nothing is implemented, so this chapter cannot be run
> yet. The code is taken from [the app](/docs/build), which compiles
> against the API as declarations
> ([Packages](/docs/ecosystem/packages#the-proposed-api)).

## Goal

A list of tasks that a person can add to, tick off, vote on and delete.
It is kept in the browser's own SQLite and survives a reload. There is
no server yet, and nothing of Mofu's: this chapter is an ordinary app,
and the chapters after it do not change the code written here.

## Build

**The project** is a React app made with Vite, with `drizzle-orm` and
`sqlocal` added. SQLocal needs the page to be cross-origin isolated, and
its Vite plugin sets the two headers while developing. The example
holds the source files only; its build setup is not written yet.

**The table**, declared in Drizzle:

```ts title="web/src/schema.ts"
export const tasks = sqliteTable('tasks', {
  id: text().primaryKey(), // made here, at random
  workspace: text().notNull(),
  title: text().notNull(),
  assignee: text(),
  notes: blob().$type<Uint8Array>(), // a Yjs document
  done: integer({ mode: 'boolean' }).notNull().default(false),
```

The key is text made on the device, at random, so that a task can be
made with no network. Each task names the workspace it belongs to; that
is used from the next chapter on. `assignee`, `notes` and `votes` are
for later chapters.

**The database**, opened and migrated as any app does it:

```ts title="web/src/db.ts"
const device = new URLSearchParams(location.search).get('device') ?? 'a'
export const client = new SQLocalDrizzle({ databasePath: `workspace-${device}.sqlite3`, reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

// The app's own migrations, run before anything reads or writes.
await db.run(sql`
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL,
    title TEXT NOT NULL,
    assignee TEXT,
    notes BLOB,
    done INTEGER NOT NULL DEFAULT 0,
    votes INTEGER NOT NULL DEFAULT 0
  )`)
```

**The writes**, each an ordinary write through Drizzle:

```ts title="web/src/tasks.ts"
export async function addTask(title: string) {
  // The key is made here, at random, so that it can be made offline.
  await db.insert(tasks).values({ id: crypto.randomUUID(), workspace, title })
}
// ...
export async function setDone(id: string, done: boolean) {
  await db.update(tasks).set({ done }).where(eq(tasks.id, id))
}
// ...
export async function remove(id: string) {
  await db.delete(tasks).where(eq(tasks.id, id))
}
```

**The screen** reads with SQLocal's reactive query, which runs again
whenever the table changes:

```tsx title="web/src/Tasks.tsx"
export function Tasks() {
  // Reading is the app's own. The query runs again whenever the table
  // changes, whoever changed it.
  const { data } = useReactiveQuery(client, db.select().from(tasks))
  const [title, setTitle] = useState('')

  return (
    <section>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!title.trim()) return
          void addTask(title)
          setTitle('')
        }}
      >
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="A task" />
      </form>
      <ul>
        {data.map((task) => (
          <li key={task.id}>
            <input
              type="checkbox"
              checked={Boolean(task.done)}
              onChange={(event) => void setDone(task.id, event.target.checked)}
            />
            {task.title}
            <button onClick={() => void vote(task.id)}>▲ {task.votes}</button>
            <button onClick={() => void remove(task.id)}>Delete</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
```

**Try it.** Add a few tasks and reload: they are still there. Open the
same address in a second tab: it shows the same tasks, and a task added
in one appears in the other, because both tabs have the same file open.

## What happens under the hood

One SQLite file in the browser's private file system, holding one table
with the rows the app wrote. Nothing else:

| id | workspace | title | done | votes |
| --- | --- | --- | --- | --- |
| `3f9c…` | `workspaces/design-team` | Write the brief | 0 | 0 |
| `a41e…` | `workspaces/design-team` | Book the room | 1 | 2 |

## What if something goes wrong?

- **Another browser, or a phone, shows nothing.** The tasks are in this
  browser's file and nowhere else. That is the next chapter.
- **The browser clears the site's storage**, and the tasks go with it.
  Chapter 3 asks the browser not to
  ([Keep a browser from clearing the database](/docs/guides/keep-browser-data)).

## Check your understanding

<details>
<summary>Why is a task's id made by the app, and not counted up by the database?</summary>

Two devices that are both offline would each give their next task the same number. An id made on the device, at random, is the same row everywhere and needs no one's leave.

</details>

<details>
<summary>The browser clears the site's storage. What is left of the tasks?</summary>

Nothing: this app has one copy, in the browser. Chapter 2 adds a second, and chapter 3 asks the browser not to clear the first.

</details>

## Architecture

- What a table must hold to if it is to be synced later: a key made on
  the device, and the rest of
  [What a synced table must hold to](/docs/architecture/tables#what-a-synced-table-must-hold-to).
- Why Mofu has no way of reading rows of its own:
  [What it is not](/docs/what-is-mofu-sync#what-it-is-not).
