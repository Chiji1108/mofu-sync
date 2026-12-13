---
title: Attachments
---

A photo, a video, a PDF, a voice note: bytes too large to be a value in a
row. A row is 2 MB at most ([Limits](/docs/architecture/tables#limits)),
and a row is sent whole to every device that holds it. So the bytes are
kept in object storage, and the row holds a small value that points at
them.

This page is the design. What a device and an actor say to each other
is in the specification ([Attachments](/docs/spec/attachments)), and the
rules are held by a model of their own
([How it is checked](#how-it-is-checked)). Nothing is built.

## What an attachment is

- **An attachment** is one upload: some bytes, kept outside SQLite, that
  never change. It has an **attachment id**, 16 random bytes made by the
  device that creates it, as a row generation is. To change a file is to
  make another attachment and point at that.
- **An attachment reference** is the value a row holds. It is one value
  in one column, so it is replaced whole and resolved like any value
  ([Column strategies](/docs/architecture/conflicts#column-strategies)).

  | In a reference | |
  | --- | --- |
  | id | which attachment |
  | hash | of the bytes, with the name of the way it was worked out |
  | size | in bytes |
  | media type | as the app gave it; nobody checks it against the bytes |
  | name | a file name to show, if any |
  | app | whatever the app puts there. Mofu does not read it |

  What a screen needs before the bytes arrive (a picture's width and
  height, a ThumbHash, a video's length) goes in *app*. Kept in columns
  of their own they could be resolved apart from the reference, and a
  row could end with one file's size beside another file's picture.
- **A column holds one reference.** A message with five photos is five
  rows of a table that [follows](/docs/architecture/placement) messages.
  So the actor never searches a value for references, and each is
  visible, placed and deleted as its row is.

A SQLite blob is still a value in a row, for what is small. An attachment
is for what is not.

### Used again, not found again

> An attachment someone can already reference can be referenced again.
> Beyond that, the same bytes are not looked for.

A file forwarded from one message to another is one attachment with two
rows that reference it. The app writes the reference it read into the
new row; nothing is uploaded, and the bytes are kept until neither row
is left. This is [rule 1](#three-rules) and needs nothing more: whoever
can see a row that references a file can read the file anyway.

What Mofu does not do is find that two uploads hold the same bytes. A
photo picked twice is two attachments. Where ids are hashes of the
content, knowing a hash stands for having the file, and the protocol
then has to take that back: Couchbase's asks a device to prove it holds
the bytes, by hashing them with a number the server picks, before it
lets a document reference an attachment the server already has, and
checks each download against the documents the reader can see. Here an
id says nothing of the content, so there is nothing to prove; and a
delete on its way never meets the same content registered again.

A client may notice that a file was attached before and use its earlier
reference. That is a saving on the device, and no promise.

## What the actor keeps

An attachment belongs to one sync actor. The actor keeps a table of its
own, one row for each:

| State | Means |
| --- | --- |
| **granted** | a device may upload it. Nothing may reference it yet |
| **stored** | the bytes are in object storage. Rows may reference it |


When no row has referenced a stored attachment for a while, it is
**released**: its row is gone from this table, its id means nothing any
more, and what is left is the object's name in a list of objects to
delete, with the time. There is no way back from released. A device that
still wants the file uploads it again, and it is stored under another
name.

With the state it keeps the hash and the size the device said, the
identity it was granted to, the name of the object in storage, and when
it entered the state. It also keeps which rows reference which
attachment, written in the transaction that writes the row.

Because this is in the actor's SQLite, whether a row may reference an
attachment is decided inside the transaction that applies the row
change. Object storage is never asked during sync.

The object's name in storage is made by the actor at each grant, at
random. It is not the attachment id, and no device learns it. So a name
is written once, and a delete is only ever of a name nothing will be
written to again.

## Three rules

1. **A row may reference only a stored attachment**, whose hash and size
   are the ones the reference says, and which the writer was granted or
   can already see referenced by a row. Otherwise the change is
   *rejected*.
2. **Reading needs a row.** A device is given the bytes of an attachment
   only where a row visible to its identity references it, or it was
   granted to that identity. An id alone opens nothing.
3. **Bytes are deleted only after the attachment has been released for
   the whole period the actor can be restored over** (30 days on a
   Durable Object), and a restore begins the count again.

## Uploading

A device creates an attachment from a file, offline or not: it copies
the bytes into its own store, works out the hash, makes the id, and the
app writes the reference into a row. The row waits in the outbox like
any write. Before the client sends a batch, it sees that every
attachment the batch references is stored:

1. The device asks to upload: id, hash, size, media type.
2. The actor refuses a size over what the app allows
   (`attachment({ maxBytes })`), and an id it already has for someone
   else. Otherwise it begins a multipart upload in storage, records the
   attachment as *granted*, and answers with a signed URL for each part.
3. The device sends the parts straight to object storage. They do not
   pass through the actor or the socket.
4. The device says it is done. The actor completes the upload itself,
   sees that the object has the size it was told, and marks it *stored*.
5. The batch is sent.

Only the actor can complete an upload, and a part's URL is of no use
once it has. That is what makes the bytes fixed: a signed URL can be
used again until it expires, so an object sent by a plain signed `PUT`
could be written over after rows already referenced it.

A device that asks again is answered by what the actor holds: *stored*
needs nothing more; *granted* is given the grant's URLs again; an id the
actor does not have is granted, whether it is new or was released.

A grant that is not finished ends when its URLs expire, and its upload
is aborted. A part sent late then has nowhere to go.

## One way to hash, one way to send

Every attachment is hashed the same way: cut into parts of 8 MiB, each
part hashed with SHA-256, and the hash in the reference is the SHA-256 of
those hashes in order. The reference names the way (`sha256-8m`), so
another can be added later without touching ids.

Every attachment is sent the same way too: a multipart upload, with one
part of the upload for each part of the hash. A small file is an upload
of one part, which storage lets be as small as it is. A part that failed
is sent again alone, and the device keeps which parts are done, in a
table that is not synced. 10,000 parts of 8 MiB is 78 GiB, the largest
attachment.

It costs a small file three calls to storage where a plain `PUT` is
one.

Hashing by parts also suits a browser, which has no way to hash a large
file without holding it in memory at once.

A device can pick an upload up where it stopped for as long as storage
keeps the unfinished upload (7 days in R2). After that it begins again.

## Reading

A device asks for an attachment by id. The actor checks rule 2 and
answers with a signed URL that lasts minutes. The client downloads to a
place of its own, in ranges so that it can go on after a break, checks
the size and the hash, and only then moves the file into its store.

A player (a browser's `<video>`, AVPlayer, ExoPlayer) is given the URL
itself and asks for the ranges it wants. So a video plays while online
without being held on the device at all.

A URL already given works until it expires, also for someone whose
access has since been revoked.

## Deleting

A row that references an attachment is deleted or pointed elsewhere:
the actor notes it in the same transaction. An attachment no row
references, for a short period the app sets, is *released*. The period
covers a file moved from one row to another in two batches, a reference
copied just as its first row is deleted, and an upload whose batch has
not arrived yet. A change that references an attachment after it was
released is *rejected*.

An object released for the whole restore period, counted from the later
of its release and the actor's last restore, is deleted: first its entry
in the actor's list, in a transaction, and afterwards the object. An
actor that stops between the two leaves an object no one names. It never
leaves a row that names bytes that are gone.

Released is final because of restores. An actor can always be restored
to a moment just before an object was deleted, when its attachment was
already released. Were a released attachment stored again on request,
that restored actor would let a row reference bytes that are gone. The
model found this; the first draft of this page had it.

The time of the last restore is kept by
[the control plane](/docs/architecture/control-plane) with the epoch, so
it is not set back with the actor.

## What is promised

> Bytes nobody needs may stay. Bytes somebody needs are not deleted.

| | |
| --- | --- |
| A row that was applied references bytes that exist | promised |
| An attachment's bytes never change | promised |
| Deleting never removes an upload made since | promised |
| After a restore, every reference in the restored rows has its bytes | promised |
| No object is ever left that nothing names | not promised |
| A file deleted in object storage by anything but Mofu | not recovered: outside what Mofu promises |
| A reference copied to another row uploads nothing | promised |
| The same bytes, uploaded twice, stored once | not offered |

Objects are left behind in two cases: an actor that stopped between the
two steps of a delete, and uploads granted after the moment an actor was
restored to. Nothing is lost by either. Version 1 has no sweep that
lists the bucket to find them.

Where each of these comes from:

| What could go wrong | What prevents it |
| --- | --- |
| A late delete removes a new upload | [Lifecycles](/docs/architecture/lifecycles): an object's name is written once |
| A row references what is not there | one transaction: the reference and the registration are checked and written together |
| The actor stops part way through deleting | state is in the database; deleting an object twice is deleting it once |
| A restore brings back a row whose bytes were deleted | rule 3 |
| A file is read by someone who learned its id | rule 2, which is [visibility](/docs/architecture/placement#rows-that-exclude-someone) |

## A row does not wait for its file

A video takes minutes to send, and operations are sent in the order they
were made. Were a row to wait for its file, every message written after
it would wait too.

So only the reference waits. The row is sent at once with null in the
attachment column, and what is written after it is sent as usual. The
writer sees the reference from the start. When the bytes are stored, the
reference is sent as an update of that one column
([A reference not yet stored](/docs/spec/attachments#a-reference-not-yet-stored)).

Nothing is sent out of order, and the actor is told nothing new: to it
this is a row, and later an ordinary update. The other way, to let the
whole row wait and send later writes ahead of it, changes the order of
writes to different rows, and an app's own constraints (a unique column,
a foreign key) may then refuse what would have been taken.

What it costs:

- an attachment column may always be null;
- another device has the row before the file, and sees null until then.
  An app that wants a row to appear only with its file writes the row
  once the attachment is stored.

The model of sync holds it: a write that is held, in any order with
every other step, with the app seeing what it wrote throughout
([How it is checked](/docs/architecture/confirmed-and-pending#how-it-is-checked)).

## On the device

The client keeps attachments in one place of its own, by id. A reference
holds no path: an iPhone's paths change between launches, and a browser
has none.

What may be removed is decided by state in SQLite, not by where a file
is:

- **never removed**: an attachment not yet stored on the server, and one
  that a change in the outbox references;
- **kept while there is room**: the rest, removed oldest first once the
  store is over the size the app set.

On iOS the store is in Application Support, which the system does not
clear, and not in Caches. A browser may clear its storage as it sees
fit. An attachment lost before it was uploaded cannot be sent: its
change is handed back to the app, as with anything else that happens to
a device's storage outside Mofu
([What can go wrong](/docs/architecture/failure-model#taken-for-granted)).

The app asks for an attachment and is told one of three things: it is
here (a file, or a URL to it); it is on the server (a URL to play, or
fetch it); it cannot be had. A row can arrive long before its bytes, and
the screen shows what the reference's *app* part holds meanwhile.

### Beside an image loader

Showing a picture is not Mofu's work either. An app already has a
library for it (Nuke on iOS, Coil on Android, the browser's own `<img>`),
with a cache of decoded and resized pictures, and Mofu does not make
another. The client gives such a library what it needs and no more:

- **A key that does not change**: the attachment id. A signed URL is
  different each time it is made, so a loader that keys its cache by URL
  would fetch the same picture again and again. An attachment never
  changes, so what a loader has under its id is good for ever.
- **A source**: the file in the store where it is there, and otherwise a
  URL made when the loader asks.

Both libraries can be given a loader of the app's for a kind of request,
so this is a few lines in the app, and the example has them. Two caches
then stand side by side and answer for different things:

| | Holds | May be cleared |
| --- | --- | --- |
| Mofu's store | the bytes as uploaded, checked against their hash; what is not yet uploaded | only as the state in SQLite allows |
| The loader's cache | pictures decoded and resized for the screen | at any time |

A picture that is only ever shown small need not enter Mofu's store at
all: the loader fetches it by URL and keeps what it made of it.

At a [reset](/docs/spec/connecting#reset) the app is handed its changes,
and the bytes they reference are still in the store. Writing the rows
again uploads them again, as new grants.

## Three layers

| | Knows | Does not know |
| --- | --- | --- |
| **The core** | a column that holds a reference; the actor's table; the three rules | what the bytes are |
| **Attachments** (a package for each client, and R2 on the server) | sending, parts, going on after a break, the device's store, checking the hash, URLs | what kind of file it is |
| **The app** | pictures, video, sound | |

Mofu has no package for media in version 1. A thumbnail, a ThumbHash, a
picture's size, a video's first frame and its length are made by the app
with what its platform has (a canvas and `<video>`, ImageIO and
AVFoundation, the Bitmap API and MediaMetadataRetriever), and shown and
played with the libraries the platform's apps already use (Nuke and
AVPlayer, Coil and Media3). [The example app](/docs/build) does each on
every platform. A thumbnail or a poster is an attachment like any other:
in the example a message's file is a row with two reference columns, the
file and its poster.

## Left out

- Finding that two uploads hold the same bytes, within an actor or
  across actors.
- Moving an attachment to another sync actor. It is uploaded there again.
- Anything the server would do to the bytes: resizing, transcoding,
  streaming formats, reading a media type from the content.
- Holding part of a file on a device.
- Encrypting attachments so that the server cannot read them.

## What Cloudflare gives, as read in December 2026

- R2 takes up to 10,000 parts in a multipart upload, each at least
  5 MiB and all but the last of one size. An upload that was completed
  or aborted is no longer there to send parts to.
- A signed URL can be used again and again until it expires.
- An unfinished multipart upload is aborted after 7 days unless the
  bucket says otherwise.
- A signed URL is for one operation on one object (`GET`, `HEAD`, `PUT`,
  `DELETE`), lasts from a second to 7 days, and is made without calling
  R2. Headers that were signed must be sent as signed. It works on R2's
  own domain only, and a browser needs the bucket's CORS rules to allow
  it.
- A Durable Object's SQLite can be restored to any moment of the last 30
  days. A restore gives back a bookmark of the moment before it, so a
  restore can be undone.

## Not yet known

- Whether a signed URL can bind the SHA-256 of what is sent, for an
  object and for a part. R2's pages show a content type bound this way
  and say nothing of a checksum. Without it, storage checks the size and
  not the content, and a device that lies can store other bytes under
  its own attachment: every reader's check of the hash would then fail.
  Whether the actor should check the hash itself, and what that costs
  for a large file.
- Signed URLs need R2's S3 credentials in the Worker, beside the
  binding. Whether sending through the Worker would do for small files.
- Whether a part can still be written between the actor's call to
  complete an upload and storage's answer, and what the object then
  holds.
- An iPhone uploads in the background only from a file to a URL. Whether
  each part must then be a file of its own.
- How the actor finds whether a visible row references an attachment
  without reading many rows, and what its table of references costs
  beside a row written.
- Whether a row should say that its file is still on its way. Another
  device sees null until the reference arrives.
- Nuke and Coil are each said to take a loader of the app's for a kind
  of request. Not yet tried with an attachment id as the key.
- Whether the period before an unreferenced attachment is released needs
  to be the app's to set.

## How it is checked

`packages/model/src/attachments.ts` is these rules as a small program of
their own, beside the model of sync
([How it is checked](/docs/architecture/confirmed-and-pending#how-it-is-checked)):
an actor's table and its rows, object storage, and time. fast-check
takes steps in any order: a grant, bytes sent (also late, also to a URL
used again), a row written or deleted, a read, the actor's alarm, a
delete that lands late or never, and the actor restored to any moment of
the restore period, including one of a history it had left.

After every step:

- a row references only an attachment that is stored, with the hash the
  row says;
- a stored attachment has its bytes, and they are the bytes it had when
  it was stored;
- a reference is taken only from someone granted the attachment or shown
  it by a row, and a read is answered only for them.

Each rule is also broken on purpose, and random histories find every
one: rule 3 counted without the restore; an object named by its id; a
row that references what is only granted, or with another hash, or
unseen; a read by id alone; a plain signed `PUT`.

What it leaves out: parts (an upload is one part), any check of what was
sent against its hash, a device's own store, and everything of sync but
a row with a reference and a visibility. That a write to the row and the
check are one transaction is how the model is written, not something it
tests.
