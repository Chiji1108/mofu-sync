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
  them. A device stops before syncing where it can tell. It can for one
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
| The actor is put to sleep or moved | Its state is in its storage; nothing is kept only in memory | by construction |
| A tombstone expires | See the row on a device away for longer | yes |
| A write of the app's on the server lands between a device's changes | It takes its place in the server's order like any batch | yes |
| The app's check rejects a change, or a constraint of the table refuses it | The change does nothing; the device is told why; later changes are judged as they come | yes (the check; not a constraint) |
| The actor is restored | It raised its epoch outside itself first; as it starts it reads that, and takes a new id. Every device is reset: it takes the actor whole, and what it had not sent is handed to its app, not sent ([Reset](/docs/spec/connecting#reset), [The control plane](/docs/architecture/control-plane)) | yes |
| A browser clears a site's database | The database comes back empty and takes its sync actors whole, as a new device. Changes it had not sent are lost, and nothing says so afterwards: the app asks the browser to keep the database, and is told whether it will ([On the device](/docs/architecture/device#in-a-browser)) | no |
| Several tabs, or an app and its widget, have one database open | They are one device. Each writes; one sends and receives | not yet |
| A database is opened for another account | It does not open, and nothing of it is read, told or sent ([One database, one account](/docs/architecture/device#one-database-one-account)) | no |
| Someone is removed, and let in again, while their device is away | Under another membership the device takes the sync actor whole, is told the results of what had been applied, and what it had not sent is handed to its app. Where the app names no membership, that is sent ([Let in again](/docs/architecture/access#let-in-again)) | yes |
| The actor stops after someone was removed and before `recheck` | Both are in one transaction, so neither or both are done; and its sockets end with it ([When what someone may do changes](/docs/architecture/access#when-what-someone-may-do-changes)) | no |
| The app removes someone and does not call `recheck` | **Nothing.** They go on being sent what is written until their connection ends, with no limit. What they write is refused | no |
| The device's clock is wrong, or goes back | It is read only for a column resolved by `latestEdit`, and only between two edits in conflict: the wrong one of the two may stand, and every device ends with it. An edit made knowing of the other stands ([The edit made last](/docs/architecture/conflicts#the-edit-made-last)) | yes |
| Devices of an older and a newer build share a sync actor | Columns a side does not have are passed over. A build whose contract the server does not take is told *incompatible*: it keeps its changes, sends nothing, and tries again ([Contracts that differ](/docs/spec/connecting#contracts-that-differ)) | yes |
| The server is deployed with another contract while sockets are open, or goes back to an older one | A socket the actor would not welcome now is closed before anything is read from it or sent to it. A newer app waits, with its changes, for a server that takes it | yes |
| The app is updated to a contract under which its unsent changes would mean something else (a column made a counter) | The device is reset for that actor: the changes are handed to the app, not sent | yes |
| A transaction of more than 1 MB (a migration that writes every row) | `changed` is told it in several calls, in that transaction. Devices are told all of it at once | not yet |
| `changed` throws, once or for days | The change stands, and the event log keeps it and what follows until `changed` takes them, in order. Sync goes on ([When `changed` is called](/docs/architecture/server#when-changed-is-called)) | not yet |
| The app deletes the alarm | Nothing is lost. Mofu's work waits for the next access ([The one alarm](/docs/architecture/server#the-one-alarm)) | not yet |

## Outside the actor, and what is done

For the layers of [Downstream](/docs/architecture/downstream), which are
designed and not built. Taken for granted of them: a call that reports
success has stored what it was given. The model has an actor that hands
its entries on and one reader that keeps its rows; calls that fail or
succeed unsaid, records read in any order, and an actor restored
are among its steps.

| What happens | What Mofu does |
| --- | --- |
| The stream cannot be reached | The actor tries again at its next alarm. Sync goes on |
| It cannot be reached for longer than an entry waits for it | The actor drops the entry and says what it skipped. Where none may be dropped, the event log grows and the app is told |
| A call to deliver entries downstream ends without saying whether it worked | It is made again; records carry their versions, so a reader applies each once |
| Records of one actor arrive out of order, or twice | A reader applies a record only when it follows where the reader stands |
| A reader is away for longer than the stream keeps records | A projection takes every actor whole. A history has a gap, on record |
| A reader is new | It is told the actors by the app, and takes each whole |
| An actor is restored | It is born again under a new id; a reader drops what it held under the old one |
| An actor is deleted | It says so first; a reader removes its rows |
| A reader meets a format it does not know | It stops |
| A copy in R2 is missing or older than the tombstones reach | The actor sends its rows itself, as without copies |
| A copy is written to R2 and the actor stops before noting it | The actor names a copy only after noting it, so the object is unused, and written over by the next |
| The control plane cannot be reached | An actor that runs goes on; one that sleeps does not start, and its devices wait ([The control plane](/docs/architecture/control-plane#what-can-go-wrong-here)) |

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
| An actor is restored | Every attachment its rows reference still has its bytes: nothing is deleted until it has been unreferenced for the whole restore period, counted again from the restore |
| An actor is restored to before an upload was complete | The attachment is granted again. Once its device sends a part, the object is found and the attachment is stored. A device that no longer has the file sends nothing, and it stays *not yet* |
| An actor is restored to before an upload | The object stays, named by nothing; the device is reset and uploads again |
| A browser clears an attachment that was not yet uploaded | The row stays, and its bytes never come. The app decides when to say so |

## Not defended against

- **A device that lies** about what it knew: the version a change was
  made on, or that it knew of a delete. It can win a conflict it should
  have lost, or make a deleted row again. It cannot do what the app's
  check for that identity would refuse.
- **A server that lies**, or code of the app's in the actor that writes
  around Mofu.
- **Loss of the actor's storage**, beyond what its host restores.
- **Two rows the app means to be one** under different keys. Mofu knows
  rows by their key.
- **A stream or a store that loses what it said it stored.** A projection
  is put right the next time it takes an actor whole; a history is not.
- **Code that reads the stream and should not.** A record carries rows
  that exclude an identity.
