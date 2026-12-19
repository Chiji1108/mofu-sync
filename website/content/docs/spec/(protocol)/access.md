---
title: Access
---

The app's own request (its URL, its credentials) decides which actor a
device asks for and which **identity** is asking. Whether that identity
may connect, and may write, is the app's to say, synchronously, from what the
actor holds: `write`, `read`, or nothing. The actor enforces the answer.

## refused

A browser is not told why a WebSocket was not opened. So a device that may
not connect is not left to guess: its socket is opened, it is sent
one **refused** message, and the socket is closed. The message has one field:

| `reason` | Meaning |
| --- | --- |
| `unauthenticated` | nobody is signed in, or the `account` of hello is not the socket's identity |
| `refused` | this identity may not connect to this actor |
| `ended` | the actor is no more |

The first may be said before the actor, where the request is first
read, without waking it. Nothing of the actor's is in the message, nor in
whatever is sent before it.

A device told *refused*, for whichever reason, tells the app, and **does not connect again by itself**:
not after a time, and not as the network comes back. The app has it connect.
It loses nothing: its rows, its cursor, its outbox and its attachments are as they were, and the
app may go on writing. What is on the device is removed by the app alone
([Letting go of an actor](/docs/spec/connecting#letting-go-of-an-actor)).

**Everything else is *offline*.** A socket that does not open, or closes without a word, says nothing of
access, and the device connects again by itself.

## When the app is asked

- **At hello**, before anything else of it is looked at but its `account`.
- **Before anything a device says is acted on**: a push, an ask, a *next*. One
  that may not stay is told so, and what it said is not acted on.
- **As the actor starts**, of every socket it finds open. Sockets outlive the
  actor's sleep, and the code it starts with may be another.
- **When the app says that an identity's access has changed** (*recheck*): for every socket of
  that identity.

An identity that may only read is welcomed and sent all that another is.
Each operation it pushes is *rejected*.

Where the app's answer is not known, since its code threw, a socket that is open is
closed without a message, and the device connects and is asked about again.

**Recheck and a transaction.** Said within a transaction of the app's, a
recheck is done once that has committed and before any of what it wrote is sent, and not at all where it
was undone. So an identity removed and rechecked in one transaction is not
sent that transaction, nor anything after it.

**With no recheck** a socket that is open goes on being sent what is written,
for as long as it is open and says nothing. Nothing in the protocol finds that out.

## Membership

The app may name, with its answer, which time this identity was let in: its
**membership**. It is the same for as long as the identity stays in, whatever else changes about it, and
another where it was removed and let in again.

The `identity` of welcome names both. So to a device, the same person let in anew is as
another: it takes the actor whole, and is reset, once it has been told the results of what the actor had applied
([Reset](/docs/spec/connecting#reset)). An open socket whose membership is
no longer the one it was welcomed under is closed without a message, and the device connects and meets the new one.

Without a membership the same identity let in again is the same: what it had not sent is sent.
