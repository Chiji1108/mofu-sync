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
([Manifest](/docs/spec/definition#manifest)). Its value is null, where
the column may be null, or one reference: a JSON object of at most
4,096 bytes, with these members and no others.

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
   device that asks again for a granted attachment before that time is
   given URLs of the same grant: the time it ends does not move.

To **end** a grant, the actor ends the upload in storage and adds its
name to the released objects
([Releasing and deleting](#releasing-and-deleting)). A part sent after
that is not kept. When a grant's time has come, what happens depends on
the rows:

- no row references the attachment: the actor ends the grant, and no
  longer has the id;
- a row references it: the attachment stays granted, though its URLs
  have ended. The next `attach` for it ends the grant and makes
  another, under another name and another grant id, as in step 4.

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
2. if the object is not of the size the grant has, takes the grant's
   time as come: `attached`, refused as *incomplete*;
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
| stored | the bytes are in storage |
| granted | in place of stored: the grant id, when the grant ends, a URL for each of some parts with the part's number, and whether there are parts after them |
| refused | in place of both: *too large*, *taken* or *incomplete* |

## A reference in a row

When a batch is applied ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)),
a change that leaves a reference in an attachment column is *rejected*
unless all of these hold:

- the value is a reference as [above](#a-reference);
- the actor has the id, granted or stored, with the hash and the size
  the reference says;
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
attachment the actor has with that hash and size.

A device therefore sends `attach` before the row: it does not send a
batch while an operation in it references an attachment the device made
and has had no `attached` for on this socket
([What the device does](#what-the-device-does)). That is one message
each way, and not the upload.

## fetch and fetched

`fetch`, from a device once welcomed:

| Field | Meaning |
| --- | --- |
| id | the attachment id |

`fetched`, the answer:

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| url | a URL that an HTTP `GET`, of the whole or of a range, reads the bytes from |
| until | when the URL ends |
| granted | in place of both: the bytes are not stored yet |

The actor answers where it has the attachment and either a row visible
to the socket's identity references it, or it was granted to that
identity: with a URL where it is stored, and as granted where it is
not. Otherwise the answer has none of the three, and does not say which
of the reasons it was. An id alone reads nothing, and learns nothing.

A URL that was given keeps working until it ends, whatever happens to
the row or to the identity meanwhile.

## Releasing and deleting

On its own, from time to time, the actor:

1. ends every grant whose time has come and whose attachment no row
   references, as above;
2. **releases** each stored attachment that no row has referenced for a
   period the app sets: it no longer has the id, and it adds the object's
   name, with the time, to a list of **released objects**. A change that
   references the id from then on is *rejected*; an `attach` for it
   begins anew, under another name;
3. takes from that list each name, of a released attachment or of a
   grant ended, that has been on it for longer than
   the host can restore over, counted from the later of when it was
   added and when the actor was last restored
   ([Restore](/docs/spec/actor-state#restore)). It removes the name in
   a transaction, and only then deletes the object.

Nothing brings a released object back. An actor restored to a time when
an attachment was stored has it as stored again, and step 3 has kept
its bytes.

No message says an attachment was released or deleted. A device learns
it as a `fetched` with no URL, or a change *rejected*.

## A reference before its bytes

A row and its file do not wait for each other. A device sends a row
that references an attachment as it sends any row, in its place in the
outbox, whether or not the bytes are stored; the bytes are sent beside
it, and may arrive long after, or never.

So a device can be sent a row whose reference is to an attachment that
is only granted. It asks with `fetch` and is answered *granted*: the
bytes are not there yet. Nothing in this draft tells it when they
are; it asks again ([What is not yet settled](/docs/spec/open)).

The actor does not say that an attachment will never arrive. A grant a
row references has no end, and its device may come back with the bytes
at any time. How long to wait before showing a file as lost is the
app's to say, from the time the row was written.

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
  `attach`, sends the parts, and sends `complete`. Its operations do not
  wait for that: a batch waits only for the `attached` that answers the
  `attach`, granted, stored or refused. Refused as *too large* or
  *taken*, the operation is sent, and comes back *rejected*.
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
