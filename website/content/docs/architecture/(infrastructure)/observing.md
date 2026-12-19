---
title: Observing
---

This page describes how Mofu shows a person what a sync actor and its
devices hold, and what happens between them: in the figures on this site
today, and in a developer tool later. It is a design. One part of it is
built, for the figures; the rest waits for a server and a client to
observe.

## One shape, whatever is observed

The figures in [Build Mofu Workspace](/docs/build) run the
[model of the protocol](/docs/architecture/confirmed-and-pending#how-it-is-checked)
in the page. They do not draw the model's state directly. The model is
observed, and the drawing reads only what was observed:

- a **snapshot**: each actor's version and tables, each device's
  connection, its tables, the rows as last confirmed, its pending changes
  and what its app has been told;
- **events**, in order: a message read at the other end of a socket, a
  write by the app, changes applied by the actor, a device connecting or
  failing to, an app told that a change was not applied.

The types are in `packages/inspection`, and they name nothing from the
model. The intent is that a running server and a running client can be
observed in the same shape, with the same drawing for both:

| What is observed | Purpose | Built |
| --- | --- | --- |
| The model | The figures on this site | yes |
| Mofu Sync running on a developer's machine | Seeing what an app in development does | no |
| A deployed sync actor | Finding out what went wrong | no |

The shape was derived from the model alone. It is not part of the protocol
and not an API of any package, and it is expected to change when a
second target is observed.

## An event is not a message

The protocol's messages are what crosses a socket. Most of what a person
wants to see does not: a write to the app's table, a change waiting in
the outbox, the actor assigning a version. So events are a separate list,
and the protocol does not change to carry them.

An event says what a message meant to the one who read it. A line from
the server is one message in the protocol. Observed, it is changes
arriving, or confirmation that the device's own change was saved, or
notice that it was refused, depending on what the device did when it read
the message.

A drawing uses one colour for a change that was not applied. The
observation keeps the protocol's term for the reason ([Terms](/docs/spec/terms)): rejected by a rule, gone
with its row, no result to come, or never sent. A device
being offline is not an outcome at all: it is the state of a connection,
kept separate from the outcome of any operation.

## Not observed is not nothing

The model can be asked anything. A deployed actor cannot be asked what
a device holds: it knows the device's connection, and nothing about its
tables or its pending changes, least of all while the device is offline.

So anything only a device can report is marked as observed or not, and a
drawing must show the difference. A device that was not observed is not
drawn as a device that holds nothing.

## Observing is not acting

In a figure, a reader takes a device offline, loses an answer, or goes
back a step. These are steps of the model, not of the observation, and
what is possible depends on what is being observed:

| | The model | On a developer's machine | Deployed |
| --- | --- | --- | --- |
| See what is held | yes | yes | the actor only |
| See events | yes | yes | the actor's only |
| Close a connection | yes | yes | no |
| Lose an answer | yes | in a test | no |
| Go back a step | yes | no | no |
| Write as the app | yes | the app does | no |

## A tool for developers

`mofu studio`, alongside `mofu generate` and `mofu check`: the drawings
from the figures, on a real app. It is not built and not started. It comes
after the server and the first client
([Roadmap](/docs/project/roadmap)), because until then the model is the
only thing to observe, and the figures already show it.

Requirements for when it is built:

- Observation is opt-in, never on by default. An actor that is not
  being observed does no more work, writes no more rows and wakes no more
  often than one that could not be observed.
- A deployed actor is observed by someone the app's own server lets in,
  with read-only access.
- What an app's tables hold is the app's users' data. The app decides
  what is shown of it, and to whom.

## Not yet known

- What a client must expose so that its pending changes and confirmed
  rows can be read, in each of the four libraries.
- Whether observing a Durable Object keeps it from sleeping, and what
  that costs ([Cost](/docs/architecture/cost)).
- How a deployed actor's events are kept for someone who starts watching
  after the fact, if they are kept at all.
