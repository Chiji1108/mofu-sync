---
title: Write on the device, or ask the server
---

An app with Mofu has two ways to change something. They differ in who decides, and so in what may be shown before it is decided.

| | Write on the device | Ask the server |
| --- | --- | --- |
| How | an ordinary write to a synced table | a request to the app's Worker, which calls the sync actor |
| With no network | works, and is sent later | fails, and the app says so |
| The server | judges it when it arrives | decides, and then writes |
| A refusal | the row goes back, and the app is told through `outcomes` | the answer to the request |
| Asked twice | Mofu applies it once | the app makes the second do nothing new |

Both end the same way: the row reaches everyone's table through sync, the asker's too. Nobody writes the answer of
a request into the synced table by hand.

## Which of the two

Write on the device what is the person's own to do, and what the server nearly always takes: a message, a task, a title, a reaction,
how far they have read.

Ask the server where one of these is so:

- **Being wrong for a moment would harm someone.** Who is in a workspace; whether a payment was made; a role.
- **There is one, and two may want it.** A seat, a booking, a name nobody else has. Offline, both would be told that it is theirs.
- **It reaches outside the actor**: an email, a charge, another sync actor. Those cannot be undone by putting a row back.
- **Only the server knows enough**: it needs rows this device does not hold, or a secret.

A check on the table is needed for both. One that says no to every device is how a table is made the server's alone:

```ts title="server/workspace.ts"
members: () => reject('members are changed on the server'),
```

## How it is shown is another question

A write on the device does not have to look finished, and a request does not have to block the screen.

| | Looks done at once | Says that it is not settled |
| --- | --- | --- |
| **Written on the device** | a reaction, a read mark | a message with *Sending…* beneath it, by `pending` ([chapter 13](/docs/build/send-again)) |
| **Asked of the server** | rarely: a switch that turns back where the request fails | *Inviting Carol…*, until the answer |

While a request is on its way, what is shown of it is the screen's own state, and not a row.

## When no answer comes

A request may have been done though its answer was lost, so the app must be able to ask again. Make the second do nothing
new: name what is made from the device (an id in the address), and say what is to be so and not what to do (`PUT` a member, not *add one more*).
A write on the device has this already: Mofu numbers it, and the server applies it once.
