---
title: Lifecycles
---

This page explains where the rules of the protocol come from. Most bugs in
a sync engine happen where two things that begin and end meet: a message
from a socket that has been replaced, a write made for a row that has since
been deleted and created again, a batch sent to a server that was restored
in between. Mofu has one rule for all of them.

> Everything that begins and ends has a name. What is sent or kept says
> which one it was made on. What was made on one does not reach another.

A rule for a new case starts here: which two lifecycles meet, and what
names each. A case that needs its own rule is a sign that something that
begins and ends has no name yet.

## What begins and ends

| | Named by | Ended by | What was made on the previous one |
| --- | --- | --- | --- |
| A sync actor's history | actor id | the actor becomes a different actor: created anew, or set back by a mechanism that gives it a new id. Version 1 has no such mechanism | is handed back to the app at a reset, not sent ([Reset](/docs/spec/connecting#reset)) |
| A contract | contract digest | the server is deployed, the app is updated | waits where the server does not accept it (*incompatible*); is handed back where it would now mean something else ([Connecting](/docs/spec/connecting)) |
| Someone's time in an actor | identity, and its membership | they are removed; a new one begins when they are let in again | the device does a full resync, and what was not sent is handed back to the app, not sent |
| A database's account | account | never | belongs to another database: it does not open |
| A row's life | row generation | the row is deleted | is answered *gone* |
| A column's value | column generation | the column is restarted | is answered *reset* ([Restarting a column](/docs/architecture/conflicts#restarting-a-column)) |
| A batch in the outbox | its number | its result arrives | if sent again, it is applied once and answered as it was |
| What a device holds | cursor, and the ranges it holds | the actor's tombstones no longer reach back to it | the device does a full resync, and keeps its outbox |
| What a screen holds | the app, or the tab, that holds it | it is released, or the tab is closed or killed | the rows stay, and are removed later ([How long rows stay](/docs/architecture/device#how-long-rows-stay)) |
| A connection | the socket, in the order hellos were read | the same client says hello again | the socket is closed, and nothing read from it is applied |
| An attachment ([Attachments](/docs/architecture/attachments)) | attachment id; in storage, a name the actor creates for each upload | it is released: no row has referenced it for a while | a delete targets a name that is never written again |
| An upload | the grant, and storage's upload id | it is finished, or it ends: no row references it and nothing was sent for an hour, or storage ended it | starts over; parts sent for a grant that ended are aborted |

The first six are generations in the narrow sense of
[Terms](/docs/spec/terms#data-model): each is nested inside the next, and
a change is applied only where all of them are the ones it was made on.
The next four apply the same rule to what is in transit, and the last two
apply it to what is kept outside the database.

## Two supporting rules

Lifecycles meet safely only if each step is atomic and nothing lives
outside the database.

- **One transaction.** A batch, its checks, the versions it takes and its
  record are one transaction on the server. An app write and its record
  are one transaction on the device. There is no moment at which one is
  done and the other is not.
- **State is in the database.** The outbox, the in-flight batch, the
  cursor, the last answer given to each client: nothing a side needs in
  order to continue is kept only in memory. An app that is killed and an
  actor that is put to sleep come back where they were.

## Where two lifecycles meet

The [model](/docs/architecture/confirmed-and-pending#how-it-is-checked)
checks each of these, with a fixed history or with the histories it
generates at random, unless the row says otherwise.

| Meeting | What holds |
| --- | --- |
| A connection is replaced, with a push still unread on the old one | If the push is read before the new hello, it is applied, and not applied again when it is sent on the new socket. If it is read after, it is not applied, and is applied once from the new socket |
| A connection is replaced, and the new hello is answered *incompatible* | The earlier socket is closed all the same |
| A connection is replaced, and someone was present on the old one | The others are told that person is gone, and hear from them again on the new socket |
| A batch is applied, and its answer is lost | When it is sent again, it is answered from what the actor kept, and changes nothing |
| Catch-up is cut off before all of it has arrived | None of it was written. When the device connects again, it is sent what its rows have become by then |
| Tombstones expire in between | The device's cursor is from before the tombstones reach: it does a full resync and ends in the actor's state |
| The app writes after the device was welcomed by an actor that is not the same actor as before, and before that actor's rows have arrived | The app wrote on the previous actor's rows. The write is handed back with the rest of the outbox, as those rows are replaced |
| Rows change while a device is sent what it missed, in parts | It is sent the rows as they were when the first part was read, and then what has changed since. Each of the two is applied as a whole |
| A device stops asking for parts, or asks too slowly | It is closed after a time, or when too much is kept for it, and starts again from its cursor. Not in the model: the server's tests cover it |
| The actor stops while a device is between two parts | If it was asleep, it wakes with the socket and the rows as they were, and continues. If it stopped and its sockets are gone, it drops what it kept when it starts. Not in the model |
| A full resync is cut off part way | The device gave up its cursor when the resync began; it starts again |
| A device is away longer than deletes are remembered | Its old inserts may create rows again: the stated limit ([What can go wrong](/docs/architecture/failure-model)) |
| The actor is not the same actor as before, while a batch is in flight | The batch is told *removed*, what was never sent is told *reset*, and nothing is created twice |
| A row is deleted and created again while a device edits the old one | The edit is *gone*; the new row is untouched |
| A column is restarted while a device's write to it waits | The write is *reset*; the device stops showing it when it hears, and removes nothing on its own |
| A column is restarted, then the row is deleted and created again | The new row has no column generations |
| A device is let in anew, with one batch applied whose answer was lost and with changes not yet sent | It is told the batch's results, and then *reset* for the rest. It does a full resync |
| Someone is removed while the actor sleeps with their socket open | When the actor wakes, it asks about every socket before it reads or sends. Not in the model: the client's tests cover it |
| The server is deployed with a different contract while sockets are open | A socket the actor would no longer welcome is closed before anything is read from it |
| A page was requested and not answered when the socket closes | What is held, or waited for, is requested again on the next socket. The first request ends with its socket |
| A page is requested while the actor sends parts | It is answered at once, and the device applies it together with the changes that bring it up to the same point |
| Several tabs with one database | One device, and one of the tabs is connected for all of them. Not in the model |
| A tab is killed while it holds a channel | The browser ends its lock, so it holds nothing more. Nothing it left in the database needs to be repaired. Not in the model: it was tried in a trial of the browser client |
| One tab removes an actor from the device while another waits for a page of it | The waiting request fails with `removed`, and the rows do not come back by themselves. Not in the model: it was tried in the same trial |
| Access is revoked while a page is waited for | The waiting request fails, and what is on the device stays. Not in the model: it was tried in the same trial |
| The app is killed between one write and the next | Nothing to do: by construction |

## What has no name yet

- **An app transaction on a device, unless the app opens it with `atomic()`.** Its writes are operations in the
  outbox, and a batch may hold more or less than one transaction. In `atomic()` the operations carry a number of the
  device's: they are sent in one batch, and the actor applies all of them or none
  ([Writes applied all or none](/docs/reference/client#writes-applied-all-or-none)).
