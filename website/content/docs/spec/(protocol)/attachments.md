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
| `size` | the number of bytes: an integer from 1 to 83,886,080,000 |
| `type` | the media type, as the device said it. Not checked |
| `name` | a file name, or absent. Not checked, and not a path |
| `meta` | any JSON value, or absent: the app's own. Mofu does not read it |

A reference is a value like any other: it is sent in row changes as
text, takes a column version, and is resolved as a value column is, by
*overwrite*, *reject*, *latest edit* or *server*. An attachment never changes, so a column
is given another file by writing another reference.

Nothing here says what the bytes are. An app that must know that a file
is the one it meant keeps a checksum of its own in `meta`, and compares.

## attach

Sent by a device once welcomed, for an attachment it made and has not
been told is stored.

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| size | as the reference has it |
| media_type | the reference's `type` |

## What the actor does with it

The actor keeps a table of attachments
([Actor state](/docs/spec/actor-state)). An attachment in it is
**granted** or **stored**.

1. If the size is more than the app allows, or more than a reference may
   say: `attached`, refused as *too large*.
2. If the actor has the id, for another identity or with another size:
   `attached`, refused as *taken*.
3. If the actor has the id and it is stored: `attached`, stored.
4. If the actor does not have the id, it begins a multipart upload in
   storage, under a name it makes at random, and keeps the attachment as
   granted: the size and the type, the socket's identity, and the upload.
   The name is the **upload id**. It is never used for another upload.
5. `attached`, with the upload id.

An actor whose app takes no attachments refuses every `attach` as *too
large*, and so does any actor asked by an identity that may not write.

Where storage does not answer in step 4, nothing is kept and the actor
closes the socket. Welcomed again, the device sends `attach` again.

## attached

| Field | Meaning |
| --- | --- |
| id | the attachment id |
| stored | the bytes are in storage |
| upload | in place of stored: the id of the upload to send the parts to |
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
as it does of a socket, and for a part or completing, whether it may
write; where it may not, the answer is 403.

The bytes are handled beside the actor, not in it. The actor is asked
first, and no byte passes through it.

### Sending a part

```text
PUT {the attachment}/{upload id}/{part}
```

A file is cut into parts of 8,388,608 bytes, the last one whatever is
left. Parts are numbered from 1. The server:

1. asks the actor whether the identity may send to this upload. It may
   where the attachment is granted to that identity and this is the
   upload it has now;
2. refuses a body that is not as long as that part is;
3. passes the bytes to storage, and answers with storage's mark for the
   part (an ETag). If storage has no such upload, it
   [tells the actor](#an-upload-that-is-gone).

The actor is not told of a part, and does not keep which have been sent.
The device does.

| Answer | Meaning |
| --- | --- |
| 204 | storage has the part. The mark is the value of the `ETag` header, as it is, with its quotes |
| 400 | the body is not as long as the part |
| 404 | nothing is granted to this identity under this id |
| 409 | this upload takes no parts: the attachment is stored, or has another upload |

A part can be sent again. Storage keeps the one that came last, and the
same bytes have the same mark.

### Completing

```text
POST {the attachment}/{upload id}
```

The body is a JSON array of the marks, one for each part, in order. The
actor:

1. judges it as it does a part, with the same answers: 404, and 409;
2. answers 400 unless there are as many marks as the size has parts;
3. asks storage to complete the upload from those parts. If storage
   refuses, the upload [is gone](#an-upload-that-is-gone);
4. keeps the attachment as stored, with the time, says so with
   [`stored`](#stored), and answers 204.

**Stored** means that the attachment has been kept in object storage and
is as many bytes long as was declared. It does not mean that anyone has
compared the bytes with the file on the device.

Only the actor completes an upload, and a completed upload takes no
more parts: once stored, the bytes do not change.

Storage answers after a time, and the actor does one thing at a time
with an attachment's upload: what else it is asked about that attachment
meanwhile waits for the outcome.

### An upload that is gone

Storage has ended the upload for being open too long, will not complete
it from the marks given, or completed it just before the actor stopped. If this is the upload the attachment has now, and the
attachment is not stored, the actor asks storage for an object under the
upload's name:

- there, and of the attachment's size: the upload had been completed. The
  actor keeps the attachment as stored, as above;
- otherwise it ends the upload, adds its name to the released objects
  ([Releasing and deleting](#releasing-and-deleting)), and begins another
  under another name. The attachment stays granted.

The request that found it is answered 204 where it was to complete and
the attachment is now stored, and 409 otherwise.

Storage that cannot be reached, or does not answer, has refused nothing:
the actor changes nothing, the answer is 503, and the device asks again.

After a 404 or a 409 the device sends `attach` again, and does what it is
told.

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
| 416 | the range begins at or after the end |

A range sent with `If-Range` is given where its value is the `ETag` this attachment was answered with, and the whole otherwise: a
browser's cache asks so for every range once it holds one part. A `HEAD` is answered the same way without the bytes. An id alone reads
nothing, and learns nothing.

An attachment holds whatever a device sent, and comes from the app's own
site. So an answer with bytes has these headers:

| Header | Why |
| --- | --- |
| `Content-Type`: the type of the reference, and `X-Content-Type-Options: nosniff` | a browser takes it for that and for nothing else |
| `Content-Security-Policy: sandbox; default-src 'none'` | opened as a page, it runs nothing in the app's name |
| `ETag`: storage's, and `Cache-Control: private, no-cache` | a copy is kept and used again, and only once the server has been asked whether this person still may |
| `Cross-Origin-Resource-Policy: same-site` | a page that is cross-origin isolated can show it |

## stored

Sent by the actor when it has kept an attachment as stored, to every
socket it has welcomed whose identity may read it: the one it is granted
to, and whoever a row shows it to.

| Field | Meaning |
| --- | --- |
| id | the attachment id |

It is said once. It has no version, and is not
said again to a device that was away: such a device asks
([A reference before its bytes](#a-reference-before-its-bytes)).

## A reference in a row

When a batch is applied ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)),
a change that leaves a reference in an attachment column is *rejected*
unless all of these hold:

- the value is a reference as [above](#a-reference);
- the actor has the id, granted or stored, with the size the reference
  says;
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
attachment the actor has with that size.

A device therefore sends `attach` before the row: it does not send a
batch while an operation in it references an attachment the device made
and has had no `attached` for on this socket
([What the device does](#what-the-device-does)). That is one message
each way, and not the upload.

## Releasing and deleting

On its own, from time to time, the actor:

1. ends every grant that no row references and for which no part has been
   asked about for the period in step 2: it ends the upload in storage, adds
   its name to the released objects, and no longer has the id;
2. **releases** each stored attachment that no row has referenced for a
   period the app sets: it no longer has the id, and it adds the object's
   name, with the time, to a list of **released objects**. A change that
   references the id from then on is *rejected*; an `attach` for it
   begins anew, under another name;
3. takes from that list each name, of a released attachment or of an
   upload given up, that has been on it for longer than
   30 days. An actor that was set back in time counts from then
   ([An actor set back](/docs/spec/actor-state#an-actor-set-back)). It deletes the object,
   and removes the name only once storage has answered: an actor that stops between the two
   still has the name, and deletes again. Removed first, a name would leave an object nobody
   knows of.

Nothing brings a released object back. An actor set back to a time when
an attachment was stored has it as stored again, and step 3 has kept
its bytes. Set back to a time when it was only granted, the actor has
it as granted. Its device, if it still has the bytes, sends `attach` and
then a part, and the upload is found to have been completed.

A grant a row references does not end.

An actor that its app ends first ends
every upload and deletes every object it has a name for, those released
among them, and only then removes what it kept. Where storage does not
answer, it tries again.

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
told is stored: the id, the size and the type, the upload id it was last
told, and the mark of each part it has sent to that upload.

- An attachment is made without the actor: the device copies the file
  into its store, and makes the id. The app writes the reference into a
  row as it writes any value.
- For each attachment it made and has not been told is stored, it sends
  `attach`. Told an upload id that is not the one it has, it drops its
  marks: they are of another upload. It sends the parts it has no mark
  of, keeps each mark as it comes, and completes the upload once it has
  them all. `stored`, or a 204 to that, says it is done.
- Its operations do not wait for any of this: a batch waits only for the
  `attached` that answers the `attach`, whatever it says. Refused as
  *too large* or *taken*, the operation is sent, and comes back
  *rejected*.
- A socket lost changes nothing it keeps. Welcomed again, it sends
  `attach`, and goes on. A part on its way meanwhile need not be stopped.
- A device that has read an attachment whole checks that it is as long
  as the reference says before it gives it to the app.
- Found to be speaking to another actor ([Reset](/docs/spec/connecting#reset)),
  it takes every attachment it made, and still has in its store, as not
  stored.
- It does not remove from its store an attachment it has not been told
  is stored, one refused among them, nor one an operation in its outbox references. Only
  the app can have these lost, by [letting go of the actor](/docs/spec/connecting#letting-go-of-an-actor). The rest it
  may remove at any time, and read again.
