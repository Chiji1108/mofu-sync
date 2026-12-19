---
title: Non-goals
description: What Mofu will not do, so that you can rely on what it does.
---

A sync engine that tries to behave as hoped in every case grows without
end: more metadata, more states, more messages. Mofu chooses what it
promises and what it does not, and writes both down.

**Correct before complete.** Within what it promises, Mofu makes no
exceptions ([What always holds](/docs/architecture/invariants)). It does
not try to cover every case, and where it cannot continue safely it stops
and says so.

**Never silently lose a local change.** A change may be refused, may turn
out to concern a row that is gone, or may be removed from the outbox
because the actor it was made on is no longer the same actor. It is never
dropped without the app being told, and nothing is reported as done that
was not done.

## What Mofu does not aim for

| Not a goal | What Mofu does |
| --- | --- |
| **Sync between devices, with no server** | Only a sync actor confirms a change. Devices keep working on their own while they cannot reach it ([Consistency and guarantees](/docs/concepts/consistency-and-guarantees)) |
| **Transactions across sync actors** | Each actor decides alone. Rows that must change together belong in one actor; everything else reaches another actor after the fact ([From one sync actor to another](/docs/architecture/actor-to-actor)) |
| **A permanent history of every change** | Mofu keeps the latest state and no log of changes. A device that was away is sent what its rows have become. A delete is remembered as a tombstone, for 90 days, and a device that was away for longer does a full resync. An app that shows a history keeps it itself, from [`onChange`](/docs/architecture/server#when-changed-is-called) |
| **Accepting every offline write** | A write that the app's check or a column's resolution refuses is refused, and the app is told why ([Conflict resolution](/docs/architecture/conflicts)) |
| **Carrying pending changes across sync contracts that differ** | A device whose contract the actor does not accept does not sync. Mofu never reads an operation recorded under one representation as another: where an update changes what the outbox means, the device is reset and its changes are handed to the app ([Reset](/docs/spec/connecting#reset)) |
| **A migration engine of Mofu's own** | Mofu never converts a column from one representation to another: a value that becomes a counter is a new column, and the app's own migration moves the data. Converting in place would require knowing what the app meant (is 70 "add 70" or "now 70"?), would have to be done identically on rows, outboxes and devices that are each at a different moment, and would leave old builds sending the old shape. A new column has none of these problems ([What may change between two manifests](/docs/architecture/definition#what-may-change-between-two-manifests)) |
| **Carrying pending changes over to another actor** | An actor that was created anew, or set back, is another actor. What was made on the old one is handed to the app, not sent ([Reset](/docs/spec/connecting#reset)) |
| **Setting an actor back in time**, in version 1 | Cloudflare can do it, at the app's own request, and Mofu does not detect it ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)) |
| **Surviving a device's database being set back or copied** | Mofu assumes that a device's database only moves forward. Where one was set back or copied, the device mostly detects it and stops, and the app can have it continue as a new client. What it had not sent is handed to the app, not sent ([A database that came from elsewhere](/docs/architecture/device#a-database-that-came-from-elsewhere)) |
| **Erasing data from a device that is not connected** | Someone who is removed is sent nothing more, and their device is told so and stops. Removing what it already holds is up to the app, and a device that never returns keeps it ([Access control](/docs/concepts/access-control)) |
| **Any database, any data library, any server** | SQLite on the device, through the libraries Mofu has a client for; a server made of actors ([Packages](/docs/reference/packages)) |
| **Large values in a row** | A row is 2 MB at most, an integer must be one that a JavaScript number holds exactly, and a change beyond either limit is refused, never truncated ([Limits](/docs/reference/limits)). Bytes that do not fit are an attachment ([Attachments](/docs/architecture/attachments)) |
| **Processing a file** | An attachment's bytes are stored and sent as they are. Thumbnails, resizing, transcoding and streaming formats are up to the app |
| **Never leaving a file behind** | Bytes nobody needs may stay in object storage; bytes somebody needs are not deleted. A file that anything other than Mofu removes from storage is not recovered |
| **Hiding data from the server** | The actor checks and resolves what is written, so it reads it ([Consistency and guarantees](/docs/concepts/consistency-and-guarantees)) |

None of these is a flaw waiting to be fixed. Each is a line drawn so that
what lies inside it stays small enough to check.

## How a new case is classified

Every case that is found is one of three kinds.

| Kind | What is done | For example |
| --- | --- | --- |
| **Must not happen** | The design prevents it, and the model checks that it does | a change applied twice; a row sent to an identity it excludes |
| **Must be handled** | It is detected, and handled safely and visibly | a contract the actor does not accept; a write refused on a conflict; a projection that missed something |
| **Accepted** | It is a stated limit | rows reaching another actor after a while; a tombstone that expired before an old insert arrived; a device's database copied and used in two places |

1. Does the case break an invariant? Then the design is wrong: the
   abstraction, the state or the protocol is changed until the case cannot
   happen.
2. If it does not, is it worth handling? A mechanism is added only where
   the need is clear. Otherwise the case is written down as a limit, here
   or on [What can go wrong](/docs/architecture/failure-model).

A limit must still be honest. It may stop a sync, refuse a change or ask
the app to act. It may not lose data without saying so.
