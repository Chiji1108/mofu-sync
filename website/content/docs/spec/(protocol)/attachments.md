---
title: Attachments
---

Bytes too large for a row are kept in object storage, and a row holds a
**reference** to them ([the design](/docs/architecture/attachments)).
Five messages on the socket say who may send bytes and who may read
them. The bytes themselves never cross the socket: a device sends them
to storage, and reads them from it, by HTTP, at URLs the actor makes.

A device whose contract has no attachment column sends none of these
messages.

## A reference

An **attachment column** is a text column the manifest marks
([Manifest](/docs/spec/definition#manifest)). It may always be null: a
row can be with others before its file is
([A reference not yet stored](#a-reference-not-yet-stored)). Its value
is null or one reference: a JSON object of at most 4,096
bytes, with these members and no others.

| Member | Meaning |
| --- | --- |
| `id` | the attachment id: 16 random bytes the device made, as 32 lowercase hex digits |
| `hash` | `sha256-8m:` and 64 lowercase hex digits ([The hash](#the-hash)) |
| `size` | the number of bytes: an integer from 1 to 83,886,080,000 |
| `type` | the media type, as the device said it. Not checked |
| `name` | a file name, or absent. Not checked, and not a path |
| `app` | any JSON value, or absent. Mofu does not read it |

A reference is a value like any other: it is sent in row changes as
text, takes a column version, and is resolved as a value column is, by
*last*, *reject* or *server*. An attachment never changes, so a column
is given another file by writing another reference.

## The hash

A file is cut into parts of 8,388,608 bytes, the last one whatever is
left. Each part's hash is its SHA-256. The attachment's hash is the
SHA-256 of the parts' hashes, 32 bytes each, in order. A file of one
part is hashed the same way: the SHA-256 of its SHA-256.

A device that has read an attachment whole checks it against the
reference's hash and size before it gives it to the app as that
attachment. Bytes that differ are not it.

Nothing in this draft checks the bytes on their way in: neither the
actor nor storage is said to compare what was sent with the hash
([What is not yet settled](/docs/spec/open)).

## attach

Sent by a device once welcomed, for an attachment it made and has not
been told is stored.

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| hash, size, type | as the reference has them |
| from | the first part it wants a URL for. 1 where it has sent none |

## What the actor does with it

The actor keeps a table of attachments
([Actor state](/docs/spec/actor-state)). An attachment in it is
**granted** or **stored**.

1. If the size is more than the app allows, or more than a reference may
   say: `attached`, refused as *too large*.
2. If the actor has the id, for another identity or with another hash or
   size: `attached`, refused as *taken*.
3. If the actor has the id and it is stored: `attached`, stored.
4. If the actor does not have the id, it begins an upload in storage
   under a name it makes at random, and keeps the attachment as granted:
   the hash, the size and the type, the socket's identity, the name, a
   **grant id** of 16 random bytes, and a time the grant ends. The name
   is not the id and is never sent.
5. `attached`, granted, with a URL for each part from `from` on, up to
   the most the actor sends at once, and whether there are more. Every
   URL takes one HTTP `PUT` of that part and ends when the grant does. A
   device that asks again for a granted attachment is given URLs of the
   same grant: the time it ends does not move.

When a grant's time has come, the actor ends the upload in storage and
no longer has the id. A part sent after that goes nowhere.

## complete

Sent by a device when storage has taken every part.

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| receipts | for each part, in order: what storage answered the `PUT` with (its `ETag` header) |

The actor, for an attachment it has as granted to the socket's identity:

1. asks storage to complete the upload from those receipts. If storage
   will not, the grant stands as it was: `attached`, refused as
   *incomplete*;
2. if the object is not of the size the grant has, deletes it and no
   longer has the id: `attached`, refused as *incomplete*;
3. keeps the attachment as stored, with the time: `attached`, stored.

Only the actor completes an upload, and a completed upload takes no
more parts: once stored, the bytes under that name do not change.

A `complete` for an upload storage has already completed (the actor
stopped before step 3) is answered by the object: there and of that
size, the attachment is stored. A `complete` for an id the actor does
not have, or has for another identity, is refused as *taken*; for one
already stored, it is answered stored.

## attached

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| stored | the bytes are in storage, and a row may reference them |
| granted | in place of stored: the grant id, when the grant ends, a URL for each of some parts with the part's number, and whether there are parts after them |
| refused | in place of both: *too large*, *taken* or *incomplete* |

## A reference in a row

When a batch is applied ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)),
a change that leaves a reference in an attachment column is *rejected*
unless all of these hold:

- the value is a reference as [above](#a-reference);
- the actor has the id as stored, with the hash and the size the
  reference says;
- the attachment was granted to the sender's identity, or some row
  visible to that identity already references it.

This is judged on the row as it would be written: after the app's check
has had its say, and after the column's resolution. It is judged in the
transaction that applies the change, from the actor's own tables.
Storage is not asked.

In the same transaction the actor keeps which rows reference which
attachment: a row inserted, updated, deleted, or deleted with its
parent changes it.

So a reference a device was sent can be written into another row
without sending anything: that is one attachment with two rows.
Identical bytes sent under another id are another attachment.

A write of the app's on the server may leave any reference whose
attachment is stored with that hash and size.

## fetch and fetched

`fetch`, from a device once welcomed:

| Field | Meaning |
| --- | --- |
| id | the attachment id |

`fetched`, the answer:

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| url | a URL that an HTTP `GET`, of the whole or of a range, reads the bytes from. Absent where the device may not read it |
| until | when the URL ends |

The actor gives a URL where it has the attachment as stored and either
a row visible to the socket's identity references it, or it was granted
to that identity. Otherwise it gives none, and does not say which of
the reasons it was. An id alone reads nothing.

A URL that was given keeps working until it ends, whatever happens to
the row or to the identity meanwhile.

## Releasing and deleting

On its own, from time to time, the actor:

1. ends every grant whose time has come, as above;
2. **releases** each stored attachment that no row has referenced for a
   period the app sets: it no longer has the id, and it adds the object's
   name, with the time, to a list of **released objects**. A change that
   references the id from then on is *rejected*; an `attach` for it
   begins anew, under another name;
3. takes from that list each name that has been on it for longer than
   the host can restore over, counted from the later of when it was
   added and when the actor was last restored
   ([Restore](/docs/spec/actor-state#restore)). It removes the name in
   a transaction, and only then deletes the object.

Nothing brings a released object back. An actor restored to a time when
an attachment was stored has it as stored again, and step 3 has kept
its bytes.

No message says an attachment was released or deleted. A device learns
it as a `fetched` with no URL, or a change *rejected*.

## A reference not yet stored

A device never sends a reference to an attachment it made and has not
been told is stored or refused. Nothing else waits for that.

When the app writes such a reference, the write of that one column is
recorded apart from the rest of the operation, as a **held write**: an
update of the column, on the row and the base version the app saw, with
no seq. The rest is an ordinary operation: an insert carries null for
the column, and an update that wrote nothing else is not recorded.

A held write is in the outbox for every rule but one:

- the app sees it, applied on top like any operation;
- its base version is raised as an operation's is, when a batch of the
  device's own is confirmed
  ([When a batch is confirmed](/docs/spec/sending#when-a-batch-is-confirmed));
- a reset hands it to the app with the rest;
- **it is in no batch.** A batch is the operations that have a seq.

It ends in one of three ways:

- `attached` says stored, or refuses as *too large* or *taken*: the held
  write takes the next seq, and is from then on an operation like any
  other, behind whatever was written meanwhile. Refused, it comes back
  *rejected*, which is how the app is told;
- the app writes the column again: the held write is dropped, and the
  new write stands in its place, held or not;
- the app deletes the row: the held write is dropped.

So the actor is sent nothing new: a row, and later an update of one
column. Another device has the row before it has the reference. A write
by another device to the column meanwhile is weighed against the held
write as against any write made when it was made: under *reject*, the
held write is *rejected*.

## What the device does

Beside its database a device keeps a **store** of bytes by attachment
id, and in its database, for each attachment it made and has not been
told is stored: the id, the hash, the size, the type, the grant id it
was last given, and the receipts of the parts storage has taken under
that grant.

- An attachment is made without the actor: the device copies the file
  into its store, hashes it, and makes the id. The app writes the
  reference into a row as it writes any value.
- For each attachment it made and has not been told is stored, it sends
  `attach`, sends the parts, and sends `complete`.
- Refused as *incomplete*, it begins again with `attach`.
- A socket lost changes nothing it keeps. Welcomed again, it sends
  `attach` with the first part it has no receipt for.
- Receipts are of one grant. Whenever `attached` names a grant id that
  is not the one the device kept, it keeps the new one, forgets its
  receipts, and sends `attach` again from part 1: the grant it had
  ended, and what it sent under it is gone.
- Found to be speaking to another actor ([Reset](/docs/spec/connecting#reset)),
  it takes every attachment it made, and still has in its store, as not
  stored.
- It does not remove from its store an attachment it has not been told
  is stored, nor one an operation in its outbox references. The rest it
  may remove at any time, and read again with `fetch`.
