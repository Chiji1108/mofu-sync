---
title: Presence and broadcast
---

Some things are worth telling the others now and not worth keeping: who
is here, who is typing, where a cursor is, a moment to share. A sync
actor passes these on to the sockets it has open and stores nothing.

They are not sync, and promise none of what sync promises.

| | A row | What is passed on |
| --- | --- | --- |
| Stored | yes | no |
| Arrives | yes, once the device connects | perhaps, if the device is connected now |
| In order | yes, the server's | not promised |
| Written offline | kept and sent later | dropped |
| Has a version, moves a cursor | yes | no |
| Costs | a row written | no row; the actor is woken |

So a thing that must not be lost is a row, however small. What is passed
on is for what the screen may show a moment late, or never.

## Two shapes

- **A presence** is what one connection says of itself, for as long as it
  is connected: where it is, whether it is typing. Saying it again
  replaces it. Someone who connects later is given everyone's, and it is
  gone when the connection closes.
- **A broadcast** is said once, to whoever is connected now.

Both are one kind of message, beside the line that carries changes and
never on it. A presence is a broadcast the actor also remembers the last
of, for each socket.

## In the app

> **Proposed API.** This code shows how it is meant to read. It is taken
> from [the example app](/docs/architecture/example), and may change before
> the first release ([Packages](/docs/architecture/packages#the-proposed-api)).

In the example, Alice's browser says which channel it has open and
whether she is typing, shows who else is, and lets everyone see a task
being finished.

```ts title="web/src/presence.ts"
/** Where a person is in the workspace, and whether they are typing there. */
export type Here = { channel: string | null; typing: boolean }
/** Something that happens once, for whoever is looking. */
export type Moment = { kind: 'celebrate'; taskId: string }
// ...
const workspace = await sync.open('workspaces/design-team')

// Say where this tab is. It replaces what was said before, and is gone
// when the tab closes or loses the network.
workspace.presence.set({ channel: 'development', typing: false })

// Everyone else who is connected, as last heard. Who each one is comes
// from the server, not from what they sent.
workspace.presence.others((others) => {
  const typing = others.filter((o) => o.value.channel === 'development' && o.value.typing)
  show(typing.length ? `${typing.map((o) => o.identity).join(', ')} typing…` : '')
})

// Said once, to whoever is connected now.
workspace.broadcast.on((moment) => {
  if (moment.kind === 'celebrate') celebrate(moment.taskId)
})
```

- **Who said it is the server's word.** The actor adds the identity it
  settled when the socket connected. What a device sends cannot say it
  is someone else.
- **The shapes are the app's**, and are types only: Mofu does not look
  inside. A device of an older version may send an older shape, so the
  app reads what arrives with that in mind.
- **No package of its own.** These are calls on a sync actor the device
  holds, in the client's core. There is no library for them to sit
  inside.

On the server the app may check what is said, as it checks a write
([Access control](/docs/architecture/access)), and name who is not sent it:

```ts title="server/workspace.ts"
passedOn: {
  // Where someone is and whether they are typing: small, and not shown to those they blocked.
  presence: (identity, value, db) => {
    if ((JSON.stringify(value) ?? '').length > 500) return reject('a presence is small')
    return { keptFrom: blockedBy(db, identity) }
  },
```

Left out, any identity that may connect may say anything to all the
others. The app's own server can broadcast too (`mofu.broadcast`), with
no sender.

## What the actor does

- **It stores nothing in its tables.** A presence is kept with its
  socket, where a Durable Object keeps a little for each socket while it
  sleeps. So a presence has a largest size, and it is small: 2KB is the
  figure read, and not yet tried.
- **It is woken by each message.** A hundred people moving a cursor
  sixty times a second wake it six thousand times a second and send six
  hundred thousand messages. The client sends a presence no more often
  than a few times a second, and the last one said wins; an app that
  needs more than that needs something else
  ([Cost](/docs/architecture/cost)).
- **It sends to every socket but the sender's**, less those the app's
  check names. It does not send by channel or by task: a presence says
  where it is, and the app shows the ones that matter. Whether to send
  only to some is an [open question](/docs/project/open-questions).
- **Sockets are the bound on how many can be present.** A Durable Object
  that sleeps is said to hold tens of thousands; long before that, every
  presence going to everyone is too much, and the app divides its actors.
- **One who may only read may still be present.** Whether a reader may
  speak is the app's check.

## What a device does

- **Nothing is kept for later.** Said while not connected, a broadcast
  is dropped. A presence is said again when the socket opens.
- **A presence belongs to a connection, and in a browser to a tab.** Two
  tabs on one database share a socket
  ([In a browser](/docs/architecture/device#in-a-browser)), and each has
  a cursor of its own; the tab that holds the socket carries the others'.
- **A client need not have it.** One that does not ignores what arrives
  and says nothing. Sync is not touched.

## With a document

A column that merges ([Columns that merge](/docs/architecture/conflicts#columns-that-merge))
holds a document; where each person's cursor is in it is a presence. Yjs
calls this awareness, and its editors draw other people's cursors from
it. Carrying Yjs's awareness on a presence is a small part
`@mofu-sync/yjs` can hold. It is not written yet.
