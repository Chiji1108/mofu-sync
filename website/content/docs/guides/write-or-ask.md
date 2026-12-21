---
title: Write on the device, or ask the server
---

An app that uses Mofu has two ways to change data. They differ in who decides, and therefore in what the app can show
before the decision is made.

| | Write on the device | Ask the server |
| --- | --- | --- |
| How | An ordinary write to a synced table | A request to the app's Worker, which calls the sync actor |
| Offline | Works, and is sent later | Fails, and the app says so |
| The server | Accepts or refuses the write when it arrives | Decides, then writes |
| A refusal | The row reverts, and the app is notified through `onFailedChange` | Comes back as the response to the request |
| Sent twice | Mofu applies it once | The app makes the second request a no-op |

Both end the same way: the row reaches everyone's table through sync, including the requester's. Nobody writes the
response to a request into the synced table by hand.

## Which to use

Write on the device for things that are the user's own to do and that the server nearly always accepts: a message, a
task, a title, a reaction, how far they have read.

Ask the server when any of these is true:

- **Being wrong for a moment would harm someone.** Who is in a workspace, whether a payment was made, a role.
- **There is only one, and two people may want it.** A seat, a booking, a name nobody else has. Offline, both would be
  told that it is theirs.
- **It reaches outside the actor**: an email, a charge, another sync actor. Reverting a row cannot undo those.
- **Only the server knows enough**: it needs rows this device does not hold, or a secret.

Every synced table declares who may write to it. This is how to make a table writable by the server alone:

```ts title="server/workspace.ts"
members: 'server', // by `invite` and `remove`
```

## How to show it is a separate question

A write on the device does not have to look finished, and a request does not have to block the screen.

| | Looks done immediately | Shows that it is not settled |
| --- | --- | --- |
| **Written on the device** | A reaction, a read mark | A message with *Sending…* beneath it, using `isPending` ([a pending message](/docs/build/chat)) |
| **Asked of the server** | Rarely: a switch that flips back if the request fails | *Inviting Carol…*, until the response arrives |

While a request is on its way, what the screen shows for it is the screen's own state, not a row.

## When no response arrives

A request may have succeeded even though its response was lost, so the app must be able to ask again. Make the second
request a no-op: name what is created from the device (an ID in the URL), and state the desired result instead of the
action (`PUT` a member, not *add one more*). A write on the device already works this way: Mofu numbers it, and the
server applies it once.
