---
title: Meet Mofu Workspace
---

One app runs through these pages: a workspace where a team talks in
channels and keeps its tasks. This part of the documentation is to make
it step by step: the server, the app in a browser, chat and tasks,
working offline, sharing, the native apps.

## The chapters

Each adds one thing to the app, and with it one idea.

**Part I: learning sync**

| | What is made | What it is about | |
| --- | --- | --- | --- |
| 1 | [Tasks kept on the device](/docs/build/local-tasks) | SQLite, the app's own tables | written |
| 2 | [The same tasks on two devices](/docs/build/sync-two-devices) | a sync actor, the log | written |
| 3 | [Work offline](/docs/build/work-offline) | confirmed and pending | written |
| 4 | [Two people, one task](/docs/build/edit-together) | a rule for each column, counters, changes that did not hold | written |

**Part II: a workspace**

| | What is made | What it is about | |
| --- | --- | --- | --- |
| 5 | [A workspace is made](/docs/build/create-a-workspace) | the name of a sync actor | written |
| 6 | [Teammates are invited](/docs/build/invite-teammates) | sign-in, who may connect and write | written |
| 7 | [Channels and messages](/docs/build/channels-and-messages) | partitions | written |
| 8 | [Older messages](/docs/build/older-messages) | pages | written |
| 9 | [Reactions](/docs/build/reactions) | a key of several columns, rows that go with a row | written |
| 10 | [Someone is blocked](/docs/build/block-someone) | rows kept from an identity | written |

**Part III: working at the same moment**

| | What is made | What it is about | |
| --- | --- | --- | --- |
| 11 | Who is typing | presence and broadcast | not yet |
| 12 | Notes written together | a column that merges, Yjs | not yet |
| 13 | My tasks, from every workspace | from one sync actor to another | not yet |

**Part IV: beyond the browser**

| | What is made | What it is about | |
| --- | --- | --- | --- |
| 14 | iPhone, Android and desktop | the native clients | not yet |
| 15 | A widget | one database, more than one process | not yet, and not before it is tried on a device |

**Part V: in production**

| | What is made | What it is about | |
| --- | --- | --- | --- |
| 16 | A workspace put back | the control plane, the epoch | not yet |
| 17 | Every change, handed on | downstream, K2 | not yet |
| 18 | Search across workspaces | a projection in D1, read from what is handed on | not yet |
| 19 | A history of changes | Basin | not yet |

Every chapter has the same parts: the goal; what is built; what happens
under the hood; what if something goes wrong; questions to check your
understanding; and where the design pages say more.

- **Under the hood is something to step through**, where the model has
  what the chapter is about. A figure shows what
  the server and each device hold after each step, and lets you carry on
  by hand. It is not a drawing: it runs the
  [model of the protocol](https://github.com/Chiji1108/mofu-sync/tree/main/packages/model)
  in the page, the same one the tests run with steps chosen at random.
  It is a model, and not Mofu Sync, which is not built.
- **The questions are meant to be hard.** Each has one right answer, and
  says why once all are answered. If the chapter and the pages it links
  to do not answer one, the documentation or the design has a hole.
- **Where a chapter changes a file an earlier one showed**, it shows the
  lines taken out and put in.
- **There is one app, not one for each chapter.** The code shown is the
  finished app's, so an early chapter shows part of a file and says what
  the rest is for.
- **Until a chapter is written**, its part of the app is shown on the
  Architecture page it belongs to
  ([Where each part is added](#where-each-part-is-added)).

It is chosen because a list of to-dos does not need most of what Mofu
does. Chat needs rows by the page and by the channel; tasks need two
people's edits to one row to come out right.

> **Proposed API.** The code is in `examples/workspace` and is written
> against the API as declarations. Nothing behind them is built, so the
> app does not run yet ([Packages](/docs/ecosystem/packages#the-proposed-api)).

## What it holds

One sync actor for each workspace, and one for each person.

| Table | In | What it shows |
| --- | --- | --- |
| `members` | the workspace | who may connect, and who may change the members |
| `channels` | the workspace | a small table held whole |
| `messages` | the workspace | divided by channel, taken by the page |
| `reactions` | the workspace | rows that go with a message; a key of three columns, taken off and put back |
| `tasks` | the workspace | a rule for each column, a counter, and notes that merge (a Yjs document) |

## Who uses it

| | Device | Library |
| --- | --- | --- |
| Alice | a browser | SQLocal, with Drizzle |
| Bob | an iPhone | SQLiteData |
| Charlie | an Android phone | Room |
| Dana | a desktop app | SeaORM |

They are used wherever a page needs someone to do something. One
history, to show how they are read:

- Alice, with no network, ticks a task as done.
- Bob changes the same task's title. His change reaches the workspace.
- Charlie deletes the task. His delete reaches the workspace after Bob's.
- Alice's browser finds the network.

Her change names a row that is gone, so it is not applied, and her app is
told so with the reason: *gone*. Catching up, her browser is sent Bob's
change and then Charlie's delete, and the task leaves her list. Nothing is
brought back, and nothing was dropped without her app hearing of it
([What always holds](/docs/architecture/invariants), 9).

## Where each part is added

| Page | What the app gains | Written for |
| --- | --- | --- |
| [Tables](/docs/architecture/tables) | its tables, and which are synced | the server and the four devices |
| [Partial sync](/docs/architecture/partial-sync) | a channel opened, older messages asked for | the four devices |
| [Where a row belongs](/docs/architecture/placement) | messages by channel, reactions with their message, a message kept from someone who was blocked | the server |
| [Access control](/docs/architecture/access) | members only; owners change the members | the server |
| [Presence and broadcast](/docs/architecture/passed-on) | who is typing in a channel; a finished task celebrated on every screen | the server and the browser |
| [Conflict resolution](/docs/architecture/conflicts) | two people edit one task; votes are counted; notes typed by two people merge | the server and the browser |
| [On the device](/docs/architecture/device) | the four apps set up, a message written, a change that did not hold | the four devices |
| [On the server](/docs/architecture/server) | the workspace's actor, and the Worker in front of it | the server |
| [From one sync actor to another](/docs/architecture/actor-to-actor) | a person's own actor holds the tasks that are theirs | the server |
| [The control plane](/docs/architecture/control-plane) | a workspace put back from a copy, ended, listed | the server |
| [Downstream](/docs/architecture/downstream) | copies, search across workspaces, a history of changes | the server |

## What it does not show

- **A channel only some members may read.** Everyone who may connect to
  a workspace is sent every channel. A private channel is a sync actor
  of its own, as a workspace is.

## Later, an app that runs

The same folder is meant to become the app itself: `server`, `web`,
`ios`, `android` and `desktop` are there now as code that compiles, or
in Android's case is written, against the proposed API. The server and
the browser come first ([Roadmap](/docs/project/roadmap)): the browser's
app is then also a demo, opened from this site, where two tabs with a
database each edit a task and go offline. It would then be what the
clients are tried against together, and where things that only show in a
real app are met: a widget that reads the same database, a notification
for a row that has just arrived.
