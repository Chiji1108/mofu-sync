---
title: Presence and broadcast
---

Two messages carry what is relayed and not stored
([the design](/docs/architecture/presence-and-broadcast)). Neither takes a version
or is written to a table, and nothing in the rest
of the protocol depends on them. A client need not implement them: one
that never sends `say` and passes over `said` conforms.

## say

Sent by a device once it has been welcomed. It is one of two things.

A **presence**: what a speaker says of itself, in place of what it said
last.

| Field | Meaning |
| --- | --- |
| speaker | a number the device chooses for who on it is speaking. One socket may carry several: the tabs of a browser that share it. 0 where there is one |
| presence | a value the app made, as JSON text, or nothing. Nothing takes the speaker's presence away |

An **event**: said once.

| Field | Meaning |
| --- | --- |
| event | a value the app made, as JSON text |

An actor reads the text as JSON, and a text that is none is no message. It does nothing else with the value. An actor may pass over what is larger than it keeps; the one that is built passes over an
event of more than 4,000 bytes, and a presence where all a socket's would then be more. A value is counted as the
bytes of its UTF-8 as JSON written by [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785), whatever the sender wrote, so
that a device in any language counts it alike; `vectors/sizes/relay.json` has cases.

## What the actor does with it

1. The app's check for what is said is called with the socket's identity
   and the message. It accepts or rejects. Accepting, it may name
   identities this excludes. Rejected, nothing more is done and the
   sender is not told.
2. An event is sent as `said` to every other welcomed socket whose
   identity it does not exclude. It is not sent to the socket that said
   it, and nothing of it is kept.
3. A presence is kept with the socket, under its speaker, with whom it
   excludes, in place of the speaker's last. It is sent as `said` to
   every other welcomed socket whose identity it does not exclude. A
   socket that was sent the speaker's last presence and is not sent this
   one is sent `said` with no presence.
4. A presence of nothing removes what is kept for the speaker, and every
   other socket that was sent the last one is sent `said` with no
   presence.

The actor's version does not change and no entry is made. A host that
puts an actor to sleep keeps what is kept with a socket, so a presence
outlasts the sleep and not the socket.

## said

| Field | Meaning |
| --- | --- |
| connection | with a presence: the number that names the socket that spoke, among the actor's open sockets |
| identity | that socket's identity, without its [membership](/docs/spec/access#membership). Not in an event of the app's on the server |
| speaker | with a presence: as `say` carried it |
| presence | bytes, or nothing: the speaker is no longer present |
| event | in place of speaker and presence: bytes |

Who spoke is the actor's word. A device says nothing of its own identity,
and so cannot speak as another.

The actor also sends `said`:

- **after welcome**, to the new socket: one for each presence kept with
  every other socket that does not exclude the new socket's identity;
- **when a socket closes**, for whatever reason: one with no presence for
  each presence kept with it, to every socket that was sent that
  presence. What was kept with the socket is gone;
- **when the app's code on the server says an event**: one to every
  welcomed socket, with no connection and no identity.

What one socket says reaches another in the order it was said. Nothing
else is promised: not that a message arrives, and not when.

## What the device does

Nothing of this is in the database.

- It keeps what it last heard of the others, by connection and speaker,
  and gives it to the app. A `said` with no presence removes one.
- When its socket is lost it forgets all of them: who was there is not
  known to be there now.
- It keeps what each of its own speakers last said, and says each again
  on every welcome. The actor kept them only with the socket that closed.
- An event is given to the app once, as it arrives, and not kept.
- An event the app says while the device is not welcomed is dropped. It
  is not sent later: by then it is no longer what is happening.
