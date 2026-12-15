---
title: Attachments
---

Bytes too large for a row are kept in object storage, and a row holds a
**reference** to them ([the design](/docs/architecture/attachments)).
Three messages on the socket say who may send bytes and when they are
there. The bytes themselves never cross the socket: a device sends them
to the server, and reads them from it, by HTTP.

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

The server checks the same thing on the way in, a part at a time
([Sending a part](#sending-a-part)): an attachment is stored only once
its parts are the ones its hash says.

## attach

Sent by a device once welcomed, for an attachment it made and has not
been told is stored.

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| hash, size, type | as the reference has them |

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
   the hash, the size and the type, the socket's identity, the name, and
   the parts taken so far, which are none. The name is not the id and is
   never sent.
5. `attached`, with the parts still to send. If none is, the actor
   stopped after the last one: it goes on as it does when the last part
   is taken ([When every part is there](#when-every-part-is-there)), and
   answers with what came of it.

An actor whose app takes no attachments refuses every `attach` as *too
large*.

## attached

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| stored | the bytes are in storage |
| missing | in place of stored: the numbers of the parts still to send, as ranges |
| refused | in place of both: *too large* or *taken* |

## Over HTTP

The bytes of an attachment are at a URL that does not change:

```text
{the URL of the actor's socket, as https}/attachments/{id}
```

A request says who is calling in the way the request that opens the
socket does, and the app's server settles it in the same way: what
reaches Mofu is the identity. Every request is judged by itself. Before
anything else the actor asks the app whether the identity may connect,
as it does of a socket, and for a part, whether it may write; where it
may not, the answer is 403.

The request and its bytes are handled beside the actor, not in it. The
actor is asked before and told after, and no byte passes through it.

### Sending a part

```text
PUT {the attachment}/{part}
```

Parts are numbered from 1 and are the parts of [the hash](#the-hash).
The server:

1. asks the actor whether the identity may send this part. It may where
   the attachment is granted to that identity and the part has not been
   taken; the actor answers with the name the upload has in storage;
2. refuses a body that is not as long as that part is;
3. passes the bytes to storage, working out their SHA-256 as they go by;
4. tells the actor the part, the name it was given in step 1, the
   SHA-256, and what storage answered.

The actor passes over what it is told under a name that is not the one
the attachment has now. Otherwise it keeps the part as taken, with its
SHA-256 and storage's mark for it (an ETag). If storage had no such
upload, the actor begins [anew](#begun-anew).

| Answer | Meaning |
| --- | --- |
| 204 | the part is taken, now or before |
| 400 | the body is not as long as the part |
| 404 | nothing is granted to this identity under this id |
| 409 | the upload was begun anew, or is not the one this part was sent to |

After a 404 or a 409 the device sends `attach` again, and sends what it
is told is missing.

### When every part is there

Once it has kept the last part, or when `attach` finds none missing,
the actor:

1. works out the hash from the parts' hashes. If it is not the one the
   attachment was granted with, the actor begins anew;
2. asks storage to complete the upload from exactly the parts it has
   kept, by their marks. If storage will not, the actor begins anew;
3. keeps the attachment as stored, with the time, and says so with
   [`stored`](#stored).

Only the actor completes an upload, and a completed upload takes no
more parts: once stored, the bytes under that name do not change, and
they are what the hash says.

Storage answers after a time, and the actor does one thing at a time
with an attachment's upload: an `attach`, a report of a part or the
actor's own clearing up that meets an upload being completed waits for
the outcome.

### Begun anew

The upload cannot be completed: storage ended it for being open too
long, its parts are wrong, or storage completed it just before the actor
stopped or was restored. The actor does not ask which. It ends the
upload, adds its name to the released objects
([Releasing and deleting](#releasing-and-deleting)), and begins another
under another name, with no part taken. The attachment stays granted.

### Reading

```text
GET {the attachment}
```

The whole, or a range of it. The server asks the actor, which answers
where it has the attachment and either a row visible to the identity
references it, or it was granted to that identity.

| Answer | Meaning |
| --- | --- |
| 200, 206 | the bytes |
| 304 | the caller has them |
| 404 | not this identity's to read, or the actor does not have it. Which of the two is not said |
| 409 | granted, and not stored yet |

A `HEAD` is answered the same way without the bytes. An id alone reads
nothing, and learns nothing.

An attachment holds whatever a device sent, and comes from the app's own
site. So an answer with bytes has these headers:

| Header | Why |
| --- | --- |
| `Content-Type`: the type of the reference, and `X-Content-Type-Options: nosniff` | a browser takes it for that and for nothing else |
| `Content-Security-Policy: sandbox; default-src 'none'` | opened as a page, it runs nothing in the app's name |
| `ETag`: the hash, and `Cache-Control: private, no-cache` | a copy is kept and used again, and only once the server has been asked whether this person still may |
| `Cross-Origin-Resource-Policy: same-site` | a page that is cross-origin isolated can show it |

## stored

Sent by the actor when it has kept an attachment as stored, to every
socket it has welcomed whose identity may read it: the one it is granted
to, and whoever a row shows it to.

| Field | Meaning |
| --- | --- |
| id | the attachment id |

It is said once. It is not in the change log, has no version, and is not
said again to a device that was away: such a device asks
([A reference before its bytes](#a-reference-before-its-bytes)).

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

## Releasing and deleting

On its own, from time to time, the actor:

1. ends every grant that no row references and for which no part has been
   taken for the period in step 2: it ends the upload in storage, adds
   its name to the released objects, and no longer has the id;
2. **releases** each stored attachment that no row has referenced for a
   period the app sets: it no longer has the id, and it adds the object's
   name, with the time, to a list of **released objects**. A change that
   references the id from then on is *rejected*; an `attach` for it
   begins anew, under another name;
3. takes from that list each name, of a released attachment or of an
   upload given up, that has been on it for longer than
   the host can restore over, counted from the later of when it was
   added and when the actor was last restored
   ([Restore](/docs/spec/actor-state#restore)). It removes the name in
   a transaction, and only then deletes the object.

Nothing brings a released object back. An actor restored to a time when
an attachment was stored has it as stored again, and step 3 has kept
its bytes. Restored to a time when it was only granted, the actor has
it as granted, and the bytes are sent again by its device, if that still
has them.

A grant a row references does not end.

No message says an attachment was released or deleted. A device learns
it as a 404, or a change *rejected*.

## A reference before its bytes

A row and its file do not wait for each other. A device sends a row
that references an attachment as it sends any row, in its place in the
outbox, whether or not the bytes are stored; the bytes are sent beside
it, and may arrive long after, or never.

So a device can be sent a row whose reference is to an attachment that
is only granted. It asks, is answered 409, and **waits** for the
attachment for as long as it holds a row that references it:

- `stored` with that id ends the wait;
- a `stored` that arrives while the device is asking is the later word.
  If the answer is then 409, the device asks again;
- welcomed on a new socket, it asks again for everything it waits for.

Connected, then, a device does not wait for what is stored, and it need
not ask from time to time.

The actor does not say that an attachment will never arrive. A grant a
row references has no end, and its device may come back with the bytes
at any time. How long to wait before showing a file as lost is the
app's to say, from the time the row was written.

## What the device does

Beside its database a device keeps a **store** of bytes by attachment
id, and in its database, for each attachment it made and has not been
told is stored: the id, the hash, the size and the type. Which parts
have been taken is the actor's to say.

- An attachment is made without the actor: the device copies the file
  into its store, hashes it, and makes the id. The app writes the
  reference into a row as it writes any value.
- For each attachment it made and has not been told is stored, it sends
  `attach`, and then the parts it is told are missing. `stored` says it
  is done. Its operations do not wait for that: a batch waits only for
  the `attached` that answers the `attach`, whatever it says. Refused as
  *too large* or *taken*, the operation is sent, and comes back
  *rejected*.
- Told that a part is missing which it was told was taken, it hashes its
  copy again before it sends. If the copy is no longer what the hash
  says, it stops: the bytes are lost, and the attachment is as one whose
  device never comes back.
- A socket lost changes nothing it keeps. Welcomed again, it sends
  `attach`, and is told what is still missing. A part on its way
  meanwhile need not be stopped: it is taken, or it is answered 404 or
  409.
- Found to be speaking to another actor ([Reset](/docs/spec/connecting#reset)),
  it takes every attachment it made, and still has in its store, as not
  stored.
- It does not remove from its store an attachment it has not been told
  is stored, nor one an operation in its outbox references. The rest it
  may remove at any time, and read again.
