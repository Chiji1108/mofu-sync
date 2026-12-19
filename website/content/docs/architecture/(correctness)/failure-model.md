---
title: What can go wrong
---

What Mofu takes for granted, what it expects to fail and what it does
then, and what it does not defend against.
[What always holds](/docs/architecture/invariants) is promised under
exactly these.

## Taken for granted

- **SQLite on the device** commits a transaction whole or not at all, and
  what it committed is there after the app is killed.
- **The actor's storage** does the same, and one actor runs in one place
  at a time: no two copies of it apply changes at once.
- **A socket** delivers what it delivers in the order it was sent, whole
  and unchanged. It may stop at any point.
- **Random bytes do not repeat**: client ids, actor ids, generations.
- **A device's database only moves forward.** It is not set back to an
  earlier state, and not copied and opened in two places, while it keeps
  its client id. A device restored from a backup that holds the database
  breaks this, and so does a file copied from one machine to another.
  The server could take new operations for ones it has applied, and drop
  them. A device goes on as a new client where it can tell. It can for one
  database set back, and the model covers that, with
  [one case](/docs/spec/connecting#a-database-set-back) where the app has by then
  been told that a change was never sent; for a database copied and
  used in two places it mostly can. What was not sent is not recovered
  ([A database that came from elsewhere](/docs/architecture/device#a-database-that-came-from-elsewhere)).

## Expected, and what is done

| What happens | What Mofu does | In the model |
| --- | --- | --- |
| A socket closes at any moment, and whatever was on its way in either direction is lost | The device reconnects and says where it is; the server sends from there. A batch not applied is sent again; one applied is not applied again | yes |
| The app is killed between any two transactions | Everything Mofu needs is in the database: the outbox, the in-flight batch, the cursor | yes (state survives a closed socket) |
| A device says hello again while an older socket of its own is open | The older socket is closed, whatever the hello is answered, and nothing read from it is applied ([Lifecycles](/docs/architecture/lifecycles)) | yes |
| A device is away longer than deletes are remembered | It takes the sync actor whole; its own unanswered changes stay. Its old inserts may make rows again: that is the stated limit | yes |
| A row and all that follow it are more than the actor has memory for | **Not settled.** The actor may be stopped, and the device asks for the same again ([How many rows may follow one](/docs/architecture/placement#how-many-rows-may-follow-one)). The app bounds them | no |
| The actor is put to sleep or moved | Its state is in its storage; nothing is kept only in memory | by construction |
| A tombstone expires | See the row on a device away for longer | yes |
| A write of the app's on the server lands between a device's changes | It takes its place in the server's order like any batch | yes |
| The app's check rejects a change, or a constraint of the table refuses it | The change does nothing; the device is told why; later changes are judged as they come | yes (the check; not a constraint) |
| The actor's storage is set back in time | **Version 1 has no way to do it, and it is not found out.** Devices and the actor then differ for good ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)). What the protocol asks of an actor that was set back, another id, is in the model | the protocol's part |
| A browser clears a site's database | The database comes back empty and takes its sync actors whole, as a new device. Changes it had not sent are lost, and nothing says so afterwards: the app asks the browser to keep the database, and is told whether it will ([On the device](/docs/architecture/device#in-a-browser)) | no |
| Several tabs have one database open | They are one device. Each writes; one sends and receives, for whatever any of them holds. One that is closed or killed holds nothing more, and where it was the one connected another takes over ([In a browser](/docs/architecture/device#in-a-browser)) | no. Tried in a trial of the browser's client, with up to three tabs opened, closed and killed at random |
| One tab takes an actor off the device while another shows it | It is gone in every tab, and each is told `removed`. It comes back when the app holds it anew or calls `retry()` ([Taking an actor off the device](/docs/architecture/device#taking-an-actor-off-the-device)) | no. In the same trial |
| An app and its widget have one database open | They are one device too. The widget's writes are sent when the app next looks ([Noticing](/docs/architecture/device#noticing)) | no, and not tried |
| A database is opened for another account | It does not open, and nothing of it is read, told or sent ([One database, one account](/docs/architecture/device#one-database-one-account)) | no |
| Someone is removed | Their device is told when it is connected, and stops trying. Its rows and its changes stay, until the app removes them or tries again. What is on a device that never connects again cannot be erased ([After access is revoked](/docs/architecture/device#after-access-is-revoked)) | no |
| Someone is removed, and let in again, while their device is away | Under another membership the device takes the sync actor whole, is told the results of what had been applied, and what it had not sent is handed to its app. Where the app names no membership, that is sent ([Let in again](/docs/architecture/access#let-in-again)) | yes |
| The actor stops after someone was removed and before `recheckAccess` | Both are in one transaction, so neither or both are done; and its sockets end with it ([When what someone may do changes](/docs/architecture/access#when-what-someone-may-do-changes)) | no |
| The app names who may connect by a function, removes someone and does not call `recheckAccess` | **Nothing.** They go on being sent what is written until their connection ends, with no limit. What they write is refused. With `memberOf` there is nothing to call | no |
| The device's clock is wrong, or goes back | It is read only for a column resolved by `latestEdit`, and only between two edits in conflict: the wrong one of the two may stand, and every device ends with it. An edit made knowing of the other stands ([The edit made last](/docs/architecture/conflicts#the-edit-made-last)) | yes |
| Devices of an older and a newer build share a sync actor | Columns a side does not have are passed over. A build whose contract the server does not take is told *incompatible*: it keeps its changes, sends nothing, and tries again ([Contracts that differ](/docs/spec/connecting#contracts-that-differ)) | yes |
| The server is deployed with another contract while sockets are open, or goes back to an older one | A socket the actor would not welcome now is closed before anything is read from it or sent to it. A newer app waits, with its changes, for a server that takes it | yes |
| The app is updated to a contract under which its unsent changes would mean something else (a column made a counter) | The device is reset for that actor: the changes are handed to the app, not sent | yes |
| A transaction of more than 1 MB (a migration that writes every row) | `onChange` is told it in several calls, in that transaction. Devices are told all of it at once | not yet |
| `onChange` throws, once or for days | The change stands, and the event log keeps it and what follows until `onChange` takes them, in order. Sync goes on ([When `onChange` is called](/docs/architecture/server#when-changed-is-called)) | not yet |
| The app deletes the alarm | Nothing is lost. Mofu's work waits for the next access ([The one alarm](/docs/architecture/server#the-one-alarm)) | not yet |

## Outside the actor, and what is done

For what is [downstream](/docs/architecture/downstream), which is
designed and not built. Taken for granted of it: a call that reports
success has stored what it was given. The model has an actor that tells
of its rows, a stream, and a projection; calls that fail or
succeed unsaid, records read late, again and in any order, and a projection asked to be filled again
are among its steps.

| What happens | What Mofu does |
| --- | --- |
| The stream cannot be reached | The actor tries again at its next alarm. Nothing is kept for it meanwhile, and sync goes on |
| It cannot be reached for longer than deletes are remembered | The actor sees that some expired untold, and tells everything again |
| A call that tells of rows ends without saying whether it worked | It is made again, with the rows as they are by then |
| Records arrive out of order, late or twice | Each is written by a rule that looks at versions and passes only, and it comes to the same |
| The reader stops halfway | What it had not acknowledged is read again |
| A reader is away for longer than the stream keeps records, or is new | `missed` is called, and the app has each of its actors tell again |
| The projection is lost, or set back in time | The app has each of its actors tell again. Where it was set back, nothing notices for it |
| A row is too large for a record | Its place in the projection is empty, and not an old row |
| An actor is ended | It says that nothing is left; the projection deletes what it had of it |
| An actor is not in the app's list | It is not asked to tell again. What it tells by itself arrives all the same |
| A reader meets a format it does not know | It stops |

For [attachments](/docs/architecture/attachments), which have a page of
the specification and a model of their own. One sentence decides each
case: bytes nobody needs may stay, and bytes somebody needs are not
deleted.

| What happens | What Mofu does |
| --- | --- |
| A device stops part way through an upload | It goes on with the parts it has not sent, for as long as storage keeps the others; after that it sends them all |
| The actor stops just after storage completed an upload | The device asks again, and the object is found. Nothing is sent again |
| A file is damaged on its device before it is sent | It is sent as it is. Mofu does not compare the bytes with anything |
| A grant is never finished | Where no row references it, it ends once nothing has been sent for a while. Where one does, it stays, and readers are told *not yet* |
| A change references an attachment the actor does not have | *rejected* |
| A device was away when an attachment was stored | It asks again when it is back |
| The actor stops between dropping an attachment and deleting its object | The object stays, named by nothing |
| A browser clears an attachment that was not yet uploaded | The row stays, and its bytes never come. The app decides when to say so |

## Not defended against

- **A device that lies** about what it knew: the version a change was
  made on, or that it knew of a delete. It can win a conflict it should
  have lost, or make a deleted row again. It cannot do what the app's
  check for that identity would refuse.
- **A server that lies**, or code of the app's in the actor that writes
  around Mofu.
- **Loss of the actor's storage, or setting it back.** Cloudflare keeps it; the app must not set it back
  ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)).
- **Two rows the app means to be one** under different keys. Mofu knows
  rows by their key.
- **A stream or a store that loses what it said it stored.** A projection
  is put right the next time the actor tells everything.
- **Code that reads the stream and should not.** A record carries rows
  that are not for everyone.
