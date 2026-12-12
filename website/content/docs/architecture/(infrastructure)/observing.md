---
title: Observing
---

How what a sync actor and its devices hold, and what happens between
them, is shown to a person: in the figures on this site today, and in a
tool for developers later. This page is a design. One part of it is
built, for the figures; the rest waits for a server and a client to
observe.

## One shape, whatever is observed

The figures in [Build Mofu Workspace](/docs/build) run the
[model of the protocol](/docs/architecture/confirmed-and-pending#how-it-is-checked)
in the page. They do not draw the model's state. The model is observed,
and what is drawn reads only what was observed:

- a **snapshot**: each actor's version and tables, each device's
  connection, its tables, the rows as last confirmed, its pending changes
  and what its app has been told;
- **events**, in order: a message read at the other end of a socket, a
  write by the app, changes applied by the actor, a device connecting or
  not, an app told that a change was not applied.

The types are in `packages/inspection`, and they name nothing of the
model. The intent is that a running server and a running client can be
observed in the same shape, and the same drawing used for both:

| What is observed | What it is for | Built |
| --- | --- | --- |
| The model | The figures on this site | yes |
| Mofu Sync running on a developer's machine | Seeing what an app in development does | no |
| A deployed sync actor | Finding out what went wrong | no |

The shape was drawn from the model alone. It is not part of the protocol
and not an API of any package, and it is expected to change when the
second thing is observed.

## An event is not a message

The protocol's messages are what crosses a socket. Most of what a person
wants to see does not: a write to the app's table, a change waiting in
the outbox, the actor giving a version. So events are their own list, and
the protocol does not change to carry them.

An event says what a message was to the one who read it. The server's
line is one message in the protocol; observed, it is changes arriving,
or word that the device's own change was saved, or that it was refused,
by what the device did on reading it.

A drawing has one colour for a change that was not applied. What is
observed keeps the protocol's word for why: `rejected` by a rule, `gone`
with its row, `removed` where no result will come, or `reset` where it was never sent. And a device
being offline is not an outcome at all: it is the state of a connection,
kept apart from the outcome of any operation.

## Not observed is not nothing

The model can be asked anything. A deployed actor cannot be asked what
a device holds: it knows the device's connection, and nothing of its
tables or its pending changes, least of all while the device is offline.

So what only a device can say is marked as observed or not, and a
drawing must show the difference. A device that was not observed is not
drawn as a device that holds nothing.

## Observing is not acting

In a figure a reader takes a device offline, loses an answer, goes back
a step. These are steps of the model, not of the observation, and what
is possible depends on what is observed:

| | The model | On a developer's machine | Deployed |
| --- | --- | --- | --- |
| See what is held | yes | yes | the actor only |
| See events | yes | yes | the actor's only |
| Close a connection | yes | yes | no |
| Lose an answer | yes | in a test | no |
| Go back a step | yes | no | no |
| Write as the app | yes | the app does | no |

## A tool for developers

`mofu studio`, beside `mofu generate` and `mofu check`: the drawings of
the figures, on a real app. It is not built and not begun. It comes
after the server and the first client
([Roadmap](/docs/project/roadmap)), because until then the only thing
to observe is the model, and that is what the figures already are.

What must hold when it is built:

- Observation is asked for, never on by default. An actor that is not
  observed does no more work, writes no more rows and wakes no more
  often than one that could not be.
- A deployed actor is observed by someone the app's own server lets in,
  for reading only.
- What an app's tables hold is the app's users' data. What is shown of
  it, and to whom, is the app's to say.

## Not yet known

- What a client must expose for its pending changes and confirmed rows
  to be read, in each of the four libraries.
- Whether observing a Durable Object keeps it from sleeping, and what
  that costs ([Cost](/docs/architecture/cost)).
- How a deployed actor's events are kept for someone who starts watching
  after the fact, if they are kept at all.
