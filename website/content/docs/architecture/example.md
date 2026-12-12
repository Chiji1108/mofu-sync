---
title: The example app
---

One app runs through these pages: a workspace where a team talks in
channels and keeps its tasks. Each page adds to it what that page is
about, so that by the last page it is whole.

It is chosen because a list of to-dos does not need most of what Mofu
does. Chat needs rows by the page and by the channel; tasks need two
people's edits to one row to come out right.

> **Proposed API.** The code is in `examples/workspace` and compiles
> against the API written as types. Nothing behind the types is built, so
> the app does not run yet ([Packages](/docs/architecture/packages#the-proposed-api)).

## What it holds

One sync actor for each workspace, and one for each person.

| Table | In | What it shows |
| --- | --- | --- |
| `members` | the workspace | who may connect, and who may change the members |
| `channels` | the workspace | a small table held whole |
| `messages` | the workspace | divided by channel, taken by the page |
| `reactions` | the workspace | rows that go with a message; a key of three columns, taken off and put back |
| `tasks` | the workspace | a rule for each column, and a counter |

## Who uses it

| | Device | Library |
| --- | --- | --- |
| Alice | an iPhone | SQLiteData |
| Bob | an Android phone | Room |
| Charlie | a desktop app | SeaORM |

The three are used wherever a page needs someone to do something. One
history, to show how they are read:

- Alice, with no network, ticks a task as done.
- Bob changes the same task's title. His change reaches the workspace.
- Charlie deletes the task. His delete reaches the workspace after Bob's.
- Alice's phone finds the network.

Her change names a row that is gone, so it is not applied, and her app is
told so with the reason: *gone*. Catching up, her phone is sent Bob's
change and then Charlie's delete, and the task leaves her list. Nothing is
brought back, and nothing was dropped without her app hearing of it
([What always holds](/docs/architecture/invariants), 9).

## Where each part is added

| Page | What the app gains | Written |
| --- | --- | --- |
| [Tables](/docs/architecture/tables) | its tables, and which are synced | the server |
| [Partial sync](/docs/architecture/partial-sync) | a channel opened, older messages asked for | not yet |
| [Where a row belongs](/docs/architecture/placement) | messages by channel, reactions with their message, a line kept from someone who was blocked | the server |
| [Access control](/docs/architecture/access) | members only; owners change the members | the server |
| [Conflict resolution](/docs/architecture/conflicts) | two people edit one task; votes are counted | the server |
| [On the device](/docs/architecture/device) | the three apps set up, and told of a change that did not hold | not yet |
| [On the server](/docs/architecture/server) | the workspace's actor, and the Worker in front of it | the server |
| [From one sync actor to another](/docs/architecture/actor-to-actor) | a person's own actor learns which tasks are theirs | not yet |
| [The control plane](/docs/architecture/control-plane) | a workspace made, put back from a copy, ended | not yet |
| [Downstream](/docs/architecture/downstream) | search across workspaces; a history of changes | not yet |

## What it does not show

- **A channel only some members may read.** Everyone who may connect to
  a workspace is sent every channel. A private channel is a sync actor
  of its own, as a workspace is.
- **A browser.** A client for the browser is last on the
  [roadmap](/docs/project/roadmap).

## Later, an app that runs

The same folder is meant to become the app itself: `server`, then
`desktop`, `ios` and `android` beside it. It would then be what the
clients are tried against together, and where things that only show in a
real app are met: a widget that reads the same database, a notification
for a row that has just arrived.
