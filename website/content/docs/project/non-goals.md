---
title: Non-goals
description: What Mofu will not do, so that what it does can be relied on.
---

A sync engine that tries to behave as hoped in every case grows without
end: more metadata, more states, more messages. Mofu chooses what it
promises and what it does not, and writes both down.

**Correct before complete.** Inside what it promises, Mofu does not give
way ([What always holds](/docs/architecture/invariants)). It does not
try to cover every case, and where it cannot go on safely it stops and
says so.

**Never silently lose a local change.** A change may be refused, may be
found to concern a row that is gone, may be taken out of the outbox
when the actor it was made on is another than before. It is never dropped without
the app being told,
and nothing is reported as done that was not.

## What Mofu does not aim for

| Not a goal | What Mofu does |
| --- | --- |
| **Sync between devices, with no server** | Only a sync actor confirms a change. Devices go on alone while they cannot reach it ([Consistency model](/docs/architecture/consistency)) |
| **Transactions across sync actors** | Each actor decides alone. Rows that must change together belong in one actor; the rest reaches another actor after the fact ([From one sync actor to another](/docs/architecture/actor-to-actor)) |
| **A history of every change, for good** | The latest state, and the changes of a recent period. A device away for longer takes the actor whole. An app that shows a history keeps it, from [`onChange`](/docs/architecture/server#when-changed-is-called) |
| **That every offline write is accepted** | A write the app's check or a column's resolution refuses is refused, and the app is told why ([Conflict resolution](/docs/architecture/conflicts)) |
| **Carrying pending changes across sync contracts that differ** | A device whose contract the actor does not take does not sync. Mofu never reads an operation recorded under one representation as another: where an update changes what the outbox means, the device is reset and the app is handed its changes ([Reset](/docs/spec/connecting#reset)) |
| **A migration engine of Mofu's own** | A column of one representation is never turned into another by Mofu: a value made a counter is a new column, moved by the app's own migration. Turning one into the other needs to know what the app meant (is 70 "add 70" or "now 70"?), has to be done alike on rows, outboxes and devices that are each at another moment, and leaves old builds sending the old shape. A new column has none of that ([What may change between two manifests](/docs/architecture/definition#what-may-change-between-two-manifests)) |
| **Carrying pending changes over to another actor** | An actor that was made anew, or set back, is another actor. What was made on the old one is handed to the app, not sent ([Reset](/docs/spec/connecting#reset)) |
| **Setting an actor back in time**, in version 1 | Cloudflare can, at the app's own asking, and Mofu does not find it out ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)) |
| **Surviving a device's database set back or copied** | Mofu takes for granted that a device's database only moves forward. Where one was set back or copied, the device mostly finds out and stops, and the app can have it go on as a new client. What it had not sent is handed to the app, not sent ([A database that came from elsewhere](/docs/architecture/device#a-database-that-came-from-elsewhere)) |
| **Erasing data from a device that is not connected** | Someone removed is sent nothing more, and their device is told so and stops. What it already holds is the app's to remove, and a device that never returns keeps it ([Access control](/docs/architecture/access)) |
| **Any database, any data library, any server** | SQLite on the device, through the libraries Mofu has a client for; a server made of actors ([Packages](/docs/reference/packages)) |
| **Large values in a row** | A row is 2 MB at most, an integer is one a JavaScript number holds exactly, and a change beyond either is refused, never cut down ([Limits](/docs/architecture/tables#limits)). Bytes that do not fit are an attachment ([Attachments](/docs/architecture/attachments)) |
| **Doing anything to a file** | An attachment's bytes are stored and sent as they are. Thumbnails, resizing, transcoding and streaming formats are the app's |
| **That no file is ever left over** | Bytes nobody needs may stay in object storage; bytes somebody needs are not deleted. A file removed from storage by anything but Mofu is not recovered |
| **Hiding data from the server** | The actor checks and resolves what is written, so it reads it ([What it is not](/docs/architecture/local-first#what-it-is-not)) |

None of these is a flaw waiting to be mended. Each is a line drawn so
that what is inside it stays small enough to be checked.

## How a new case is judged

Every case found is one of three kinds.

| Kind | What is done | For example |
| --- | --- | --- |
| **Must not happen** | The design prevents it, and the model checks that it does | a change applied twice; a row sent to an identity it excludes |
| **Must be handled** | It is detected, and dealt with safely and in the open | a contract the actor does not take; a write refused on a conflict; a projection that missed something |
| **Accepted** | It is a stated limit | rows reaching another actor after a while; a tombstone expired before an old insert arrived; a device's database copied and used in two places |

1. Does the case break something that always holds? Then the design is
   wrong: the abstraction, the state or the protocol is changed until it
   cannot happen.
2. If it does not, is it worth handling? A mechanism is added only where
   the need is plain. Otherwise the case is written down as a limit,
   here or on [What can go wrong](/docs/architecture/failure-model).

A limit must still be honest. It may stop a sync, refuse a change or ask
the app to act. It may not lose data without saying so.
