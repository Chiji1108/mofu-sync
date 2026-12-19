---
title: What can go wrong
---

This page lists what Mofu assumes, which failures it expects and how it
handles each, and what it does not defend against.
[What always holds](/docs/architecture/invariants) is guaranteed under
exactly these conditions.

## Taken for granted

- **SQLite on the device** commits a transaction completely or not at all,
  and committed data is still there after the app is killed.
- **The actor's storage** does the same, and an actor runs in one place at
  a time: no two copies of it apply changes at once.
- **A socket** delivers what it delivers in the order it was sent, complete
  and unchanged. It may stop at any point.
- **Random bytes do not repeat**: client ids, actor ids, generations.
- **A device's database only moves forward.** While it keeps its client id,
  it is not set back to an earlier state, and not copied and opened in two
  places. Restoring a device from a backup that contains the database
  breaks this, and so does copying the file from one machine to another.
  The server could then mistake new operations for ones it has already
  applied, and drop them. Where the device can tell, it continues as a new
  client. It can tell for one database set back, and the model covers
  that, with [one case](/docs/spec/connecting#a-database-set-back) where
  the app has by then been told that a change was never sent. For a
  database copied and used in two places, it mostly can. What was not sent
  is not recovered
  ([A database that came from elsewhere](/docs/architecture/device#a-database-that-came-from-elsewhere)).

## Expected failures

| What happens | What Mofu does | In the model |
| --- | --- | --- |
| A socket closes at any moment, and everything in transit in either direction is lost | The device reconnects and reports where it is; the server sends from there. A batch that was not applied is sent again; a batch that was applied is not applied again | yes |
| The app is killed between any two transactions | Everything Mofu needs is in the database: the outbox, the in-flight batch, the cursor | yes (state survives a closed socket) |
| A device says hello again while one of its own older sockets is open | The older socket is closed, however the hello is answered, and nothing read from it is applied ([Lifecycles](/docs/architecture/lifecycles)) | yes |
| A device is away longer than deletes are remembered | It does a full resync of the sync actor; its own unanswered changes stay. Its old inserts may create rows again: that is the stated limit | yes |
| A write would make what follows one row more than a page may carry | The write is rejected, like one the app's check refuses: what follows one row is at most 2,000,000 bytes, as the actor counts them. Rows counted before their table gained a column may still exceed it ([How many rows may follow one](/docs/architecture/placement#how-many-rows-may-follow-one)) | no |
| The actor is put to sleep or moved | Its state is in its storage; nothing is kept only in memory | by construction |
| An app write on the server lands between a device's changes | It takes its place in the server's order like any batch | yes |
| The app's check rejects a change, or a table constraint refuses it | The change has no effect; the device is told why; later changes are judged as they come | yes (the check; not a constraint) |
| The actor's storage is set back in time | **Version 1 does not support this, and it is not detected.** Devices and the actor then differ permanently ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)). What the protocol requires of an actor that was set back, a new id, is in the model | the protocol's part |
| A browser clears a site's database | The database comes back empty and does a full resync of its sync actors, as a new device. Changes it had not sent are lost, and nothing reports that afterwards: the app asks the browser to keep the database, and is told whether it will ([On the device](/docs/architecture/device#in-a-browser)) | no |
| Several tabs have one database open | They are one device. Each tab writes; one tab sends and receives, for everything any of them holds. A tab that is closed or killed holds nothing more, and if it was the connected one, another takes over ([In a browser](/docs/architecture/device#in-a-browser)) | no. Tried in a trial of the browser client, with up to three tabs opened, closed and killed at random |
| One tab removes an actor from the device while another tab shows it | The actor is gone in every tab, and each is told `removed`. It comes back when the app holds it again or calls `retry()` ([Taking an actor off the device](/docs/architecture/device#taking-an-actor-off-the-device)) | no. In the same trial |
| An app and its widget have one database open | They are one device too. The widget's writes are sent the next time the app looks ([Noticing](/docs/architecture/device#noticing)) | no, and not tried |
| A database is opened for another account | It does not open, and nothing in it is read, reported or sent ([One database, one account](/docs/architecture/device#one-database-one-account)) | no |
| Someone is removed | Their device is told when it is connected, and stops trying. Its rows and its changes stay until the app removes them or tries again. Data on a device that never connects again cannot be erased ([After access is revoked](/docs/architecture/device#after-access-is-revoked)) | no |
| Someone is removed, and let in again, while their device is away | Under a different membership, the device does a full resync of the sync actor, is told the results of what had been applied, and what it had not sent is handed to its app. Where the app names no membership, the unsent changes are sent ([Access control](/docs/concepts/access-control)) | yes |
| The actor stops after someone was removed, before it has looked at their sockets | The removal is one transaction. As the actor starts again, it asks about every socket it kept, before it reads from one or sends to one ([Access control](/docs/concepts/access-control)) | no |
| The app names who may connect with a function, removes someone and does not call `recheckAccess` | **Nothing, while they only listen.** They keep receiving what is written until their connection ends, with no limit. The actor asks again when their device sends anything, or when the actor starts: the device is then refused, and its connection closed. With `memberOf` there is nothing to call | no |
| The device's clock is wrong, or moves backward | The clock is read only for a column resolved by `latestEdit`, and only between two conflicting edits: the wrong one of the two may win, and every device ends up with it. An edit made with knowledge of the other wins ([The edit made last](/docs/architecture/conflicts#the-edit-made-last)) | yes |
| Devices on an older and a newer build share a sync actor | Columns that one side does not have are skipped. A build whose contract the server does not accept is told *incompatible*: it keeps its changes, sends nothing, and tries again ([Contracts that differ](/docs/spec/connecting#contracts-that-differ)) | yes |
| The server is deployed with a different contract while sockets are open, or goes back to an older one | A socket the actor would no longer welcome is closed before anything is read from it or sent to it. A newer app waits, with its changes, for a server that accepts it | yes |
| The app is updated to a contract under which its unsent changes would mean something else (a column made a counter) | The device is reset for that actor: the changes are handed to the app, not sent | yes |
| A transaction of more than 1 MB (a migration that writes every row) | `onChange` receives it in several calls, within that transaction. Devices are sent it in parts, and apply it as a whole | not yet |
| `onChange` throws, once or for days | The change stands, and the event log keeps it and everything after it until `onChange` accepts them, in order. Sync continues ([When `onChange` is called](/docs/architecture/server#when-changed-is-called)) | not yet |
| The app deletes the alarm | Nothing is lost: what the alarm does is worked out from what is stored. Mofu sets the alarm again when the actor next starts ([The one alarm](/docs/architecture/server#the-one-alarm)) | not yet |

## Failures outside the actor

This section covers [downstream](/docs/architecture/downstream). It assumes one thing: a call that reports success
has stored what it was given. The model has an actor that delivers its
rows, a stream, and a projection. Its steps include calls that fail or
succeed without saying so, records read late, more than once and in any
order, and a projection that is asked to refill.

| What happens | What Mofu does |
| --- | --- |
| The stream cannot be reached | The actor tries again after a second, and waits twice as long each time, up to a minute. Nothing is kept for the stream in the meantime, and sync continues |
| The stream cannot be reached for longer than deletes are remembered | The actor sees that some tombstones expired before they were delivered, and delivers everything again |
| A call that delivers rows ends without saying whether it worked | The call is made again, with the rows as they are by then |
| Records arrive out of order, late or twice | Each is written by a rule that looks only at versions and passes, and the result is the same |
| The reader stops halfway | What it had not acknowledged is read again |
| A reader is away for longer than the stream keeps records, or is new | It notices by its own clock. It asks each actor in the app's list to deliver everything again, and deletes what it holds of any actor that is not in the list |
| The projection is lost, or set back in time | The app has each of its actors deliver everything again. If the projection was set back, nothing detects that for the app |
| A row is too large for a record | Its place in the projection is empty, rather than holding an old row |
| An actor is ended | It says that nothing is left; the projection deletes what it had of that actor |
| An actor is not in the app's list | It is not asked to deliver again, and a reader that was away too long deletes what it holds of that actor. What the actor delivers on its own still arrives |
| A reader meets a format it does not know | It stops |

The next table covers [attachments](/docs/architecture/attachments), which
have their own page of the specification and their own model. One sentence
decides each case: bytes nobody needs may stay, and bytes somebody needs
are not deleted.

| What happens | What Mofu does |
| --- | --- |
| A device stops part way through an upload | It continues with the parts it has not sent, for as long as storage keeps the others; after that it sends all of them |
| The actor stops just after storage completed an upload | The device asks again, and the object is found. Nothing is sent again |
| A file is damaged on its device before it is sent | It is sent as it is. Mofu does not compare the bytes with anything |
| A grant is never finished | Where no row references it, it ends once nothing has been sent for a while. Where a row does, it stays, and readers are told *not yet* |
| A change references an attachment the actor does not have | *rejected* |
| A device was away when an attachment was stored | It asks again when it is back |
| The actor stops between deleting a released attachment's object and dropping its name | The name stays, and the delete is made again |
| A browser clears an attachment that was not yet uploaded | The row stays, and its bytes never arrive. The app decides when to say so |

## Not defended against

- **A device that lies** about what it knew: the version a change was made
  on, or that it knew of a delete. It can win a conflict it should have
  lost, or create a deleted row again. It cannot do anything the app's
  check for that identity would refuse.
- **A server that lies**, or app code in the actor that writes around
  Mofu.
- **Loss of the actor's storage, or setting it back.** Cloudflare keeps
  it; the app must not set it back
  ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)).
- **Two rows the app means to be one** under different keys. Mofu
  identifies rows by their key.
- **A stream or a store that loses what it said it stored.** A projection
  is corrected the next time the actor delivers everything.
- **Code that reads the stream and should not.** A record carries rows
  that are not for everyone.
