---
title: Lifecycles
---

Where the rules of the protocol come from. Most of what goes wrong in a
sync engine goes wrong where two things that begin and end meet: a
message from a socket that has been replaced, a write made for a row that
has since been deleted and made again, a batch sent to a server that was
restored in between. Mofu has one rule for all of them.

> Everything that begins and ends has a name. What is sent or kept says
> which one it was made on. What was made on one does not reach another.

A rule for a new case is first looked for here: which two lifecycles
meet, and what names each. A case that needs a rule of its own is a sign
that something that begins and ends has no name yet.

## What begins and ends

| | Named by | Ended by | What was made on the one before |
| --- | --- | --- | --- |
| A sync actor's history | actor id | the actor is another: made anew, or set back by a way that gives it another id. Version 1 has no such way | is handed back to the app at a reset, not sent ([Reset](/docs/spec/connecting#reset)) |
| A contract | contract digest | the server is deployed, the app is updated | waits where the server does not take it (*incompatible*); is handed back where it would now mean something else ([Connecting](/docs/spec/connecting)) |
| Someone's time in an actor | identity, and its membership | they are removed; a new one begins as they are let in again | the rows are taken again whole, and what was not sent is handed back to the app, not sent |
| A database's account | account | never | is another database's: it does not open |
| A row's life | row generation | the row is deleted | is answered *gone* |
| A column's value | column generation | the column is restarted | is answered *reset* ([Restarting a column](/docs/architecture/conflicts#restarting-a-column)) |
| A batch in the outbox | its number | its result arrives | sent again, it is applied once and answered as it was |
| What a device holds | cursor, and the ranges it holds | the actor's tombstones no longer reach back to it | the device takes the actor whole, and keeps its outbox |
| What a screen holds | the app, or the tab, that holds it | it is released, or the tab is closed or killed | the rows stay, and are removed later ([How long rows stay](/docs/architecture/device#how-long-rows-stay)) |
| A connection | the socket, in the order hellos were read | the same client says hello again | the socket is closed, and nothing read from it is applied |
| An attachment (a design: [Attachments](/docs/architecture/attachments)) | attachment id; in storage, a name the actor makes for each upload | it is released: no row has referenced it for a while | a delete is of a name that is never written again |
| An upload | the grant, and storage's upload id | it is finished, or its URLs expire | begins again; parts sent for a grant that ended are aborted |

The first six are generations in the narrow sense of
[Terms](/docs/spec/terms#data-model): one inside the next, and a change
is applied only where all are the ones it was made on. The next four are
the same rule about what is on its way, and the last two the same rule
about what is kept outside the database.

## Two rules beside it

Lifecycles meet safely only if each step is whole and nothing lives
outside the database.

- **One transaction.** A batch, its checks, the versions it takes and its
  record are one transaction on the server. A write of the app's and its
  record are one transaction on the device. There is no moment at which
  one is done and the other is not.
- **State is in the database.** The outbox, the in-flight batch, the
  cursor, what each client was last answered: nothing a side needs to go
  on is kept only in memory. An app killed and an actor put to sleep
  come back where they were.

## Where two meet

Each of these is held by the [model](/docs/architecture/confirmed-and-pending#how-it-is-checked),
by a history written out or by those it makes at random, unless it says
otherwise.

| Meeting | What holds |
| --- | --- |
| A connection replaced, with a push still unread on the old one | Read before the new hello, the push is applied, and not again when it is sent on the new socket. Read after, it is not applied, and is applied once from the new socket |
| A connection replaced, and the new hello is answered *incompatible* | The earlier socket is closed all the same |
| A connection replaced, and someone was present on the old one | The others are told they are gone, and hear them again from the new socket |
| A batch applied, and its answer lost | Sent again, it is answered from what the actor kept, and changes nothing |
| Catch-up cut off before it has arrived whole | Nothing of it was written. The device, connecting again, is sent what its rows have come to by then |
| Tombstones expire in between | The device is from before they reach: it takes the actor whole and ends as the actor is |
| The app writes after the device was welcomed by an actor that is another than before, and before that actor's rows have come | It wrote on the rows of the actor before. The write is handed back with the rest of the outbox, as those rows are replaced |
| Rows change while a device is sent what it missed, in parts | It is sent the rows as they were when the first part was read, and then what has changed since. Each is taken in whole |
| A device stops asking for parts, or asks too slowly | It is closed after a time, or when too much is kept for it, and begins again from its cursor. Not in the model: the server's tests hold it |
| The actor stops while a device is between two parts | Asleep, it wakes with the socket and the rows as they were, and goes on. Stopped with its sockets gone, it drops what it kept as it starts. Not in the model |
| A full resync cut off part way | The device gave up its cursor when it began; it begins again |
| A device away longer than deletes are remembered | Its old inserts may make rows again: the stated limit ([What can go wrong](/docs/architecture/failure-model)) |
| The actor is another than before, while a batch is in flight | The batch is told *removed*, what was never sent is told *reset*, and nothing is made twice |
| A row deleted and made again while a device edits the old one | The edit is *gone*; the new row is untouched |
| A column restarted while a device's write to it waits | The write is *reset*; the device stops showing it when it hears, and takes nothing out itself |
| A column restarted, then the row deleted and made again | The new row has no column generations |
| A device let in anew, with a batch applied whose answer was lost and changes not yet sent | It is told the batch's results, and then *reset* of the rest. It takes the rows whole |
| Someone removed while the actor sleeps with their socket open | The actor asks about every socket as it wakes, before it reads or sends. Not in the model: the client's tests hold it |
| The server deployed with another contract while sockets are open | A socket the actor would not welcome now is closed before anything is read from it |
| A page asked for and not answered when the socket closes | What is held, or waited for, is asked for again on the next. The first request ends with its socket |
| A page asked for while the actor sends parts | It is answered at once, and the device takes it in with the changes that bring it as far |
| Several tabs with one database | One device, and one of the tabs is connected for all. Not in the model |
| A tab is killed while it holds a channel | The browser ends its lock, so it holds nothing more. Nothing it left in the database has to be put right. Not in the model: it was tried in a trial of the browser's client |
| One tab takes an actor off the device while another waits for a page of it | What waits fails, with `removed`, and the rows do not come back by themselves. Not in the model: it was tried in the same trial |
| Access is revoked while a page is waited for | What waits fails, and what is on the device stays. The same |
| The app killed between a write and the next | Nothing to do: by construction |

## What has no name yet

- **A transaction of the app's on a device.** Its writes are operations
  in the outbox, and a batch may hold more or less than one transaction.

It is on [Open questions](/docs/project/open-questions).
