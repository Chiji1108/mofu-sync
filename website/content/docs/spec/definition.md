---
title: Definition
---

Device and actor agree on more than the messages: which tables are
synced, and of each its key, its partition column, the parent its rows
follow, its mode, and how a change to each column is represented
([Terms](/docs/spec/terms)). That agreement is the **sync contract**,
and it is written as a **manifest**
([the design](/docs/architecture/definition)).

A sync definition, which the app writes, says more than the contract:
how the actor resolves a write to each column. That part is the
server's alone. It is in no manifest, and no device is told it.

## Manifest

One for each kind of actor an app has.

| Field | Meaning |
| --- | --- |
| actor | a name for the kind of actor |
| tables | the synced tables |

A table:

| Field | Meaning |
| --- | --- |
| name | the table's name, as row changes carry it |
| key | the key's columns, in the key's order |
| columns | the synced columns |
| partition by | the partition column, if the table is partitioned. It is never null, and its representation is *value* |
| paged | whether the table's mode is paged |
| parent | the parent's table, and the columns that hold the parent's key, in that key's order |

A column:

| Field | Meaning |
| --- | --- |
| name | the column's name |
| type | what SQLite stores: integer, real, text or blob |
| nullable | whether it may be null |
| representation | what a device sends of a write to the column: *value*, *counter*, *set*, *map* or *payload* |
| format | A merge format, a logical type or extension, or a canonical scalar descriptor covering the primitive, declared resolver and constraint keywords |
| attachment | whether the column holds a reference to an attachment ([Attachments](/docs/spec/attachments#a-reference)). Such a column is text, and a *value* column |

A manifest is a protobuf message, `mofu.v1.Manifest`
(`packages/definition/proto`). Its **contract digest**, or **digest**, is the first 8 bytes of
the SHA-256 of that message, written with its fields in the order of
their numbers, a field that holds its default left out, its tables in
the order of their names, and each table's columns in the order of
their names. Only what generates a device's definition and the actor work a digest
out; a device says the one it was given.

A digest is a fingerprint and nothing more. It says whether two sides
hold the same contract, not which of two contracts is the newer.

## Column strategies

A column's **strategy** is how it is synced. It has up to three parts,
and only the first is in the contract.

| Part | What it says | Who holds it |
| --- | --- | --- |
| **Representation** | what a device records of a write, and what is sent | device and actor: it is in the manifest |
| **Compaction** | how operations on one column are joined before they are sent | follows from the representation |
| **Resolution** | what the actor makes of what arrives | the actor alone |

A device does four things with a column, and each needs the
representation and nothing else: it records a write as an operation, it
joins operations where that loses nothing, it sends them, and it shows
its outbox over the confirmed rows.

| Representation | A device records and sends | Joined before sending | The actor |
| --- | --- | --- | --- |
| *value* | the value written, with its base version and its edit time | never: every write is sent, in order | resolves each write by the column's resolution |
| *counter* | the amount added | the amounts add up | adds it |
| *set* | the elements the write put in, and those it took out | by element: the last write of each stands | puts in and takes out, in the order the writes arrive |
| *map* | the keys the write set, with their values, and those it removed | by key: the last write of each stands | sets and removes, in the order the writes arrive |
| *payload* | a merge payload of the column's format | as the format merges: one payload | merges it in |

A set is stored as a JSON array with no element twice, and a map as a JSON
object, both in a text column that is never null. An element of a set is a
text or a number: two are one where they are the same value of the same
kind, so the text `1` and the number 1 are two. The order of the array says
nothing, and a write that only changes it is no write. A key of a map holds
a text, a number, true, false or null, and never a list or an object. Two
of them are one by the same rule, so 1 and 1.0 are one, and neither is the
text `1` or true; a key that holds null is a key the map has. The order of
the keys says nothing either. The app writes the column whole; a trigger
records what that write changed, from the value before it. What is no such
array or object is refused: by the device as the app writes it, and by the
actor.

A **resolution** is a function of the value held, the value arriving, and whether the column is in conflict. It returns the
value the column is to hold, or refuses the write. It must give the same answer for the same three. An app may give
one of its own. These are known by name:

| Resolution | The actor writes |
| --- | --- |
| *overwrite* | the arriving value |
| *reject* | the arriving value, unless the column is in conflict: then the write is refused |
| *latest edit* | the arriving value, unless the column is in conflict and the value held was edited later: then the write is refused |
| *first* | the arriving value where the value held is null; the value held otherwise |
| *max*, *min* | the greater, or the lesser, of the value held and the value arriving |
| *any*, *all* | true if either is true; true only if both are |

Where nothing is said of a column its resolution is *overwrite*.

*Latest edit* alone is not such a function, as it needs the times of the edits too. Under it a column holds two things, a value and the time of its
edit, and a change of either is a change
([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
The times are of the devices' clocks. Where every clock is right, the edit
made last stands, in whatever order the edits arrive. Where one is
wrong, nothing is promised of two edits in conflict but that one of them
stands, and that every device ends with it.

A resolution is asked for every write of the column a device sends, in
conflict or not. It is not asked where a row is made, nor for a write of
the app's on the server ([A write of the app's on the server](/docs/spec/sending#a-write-of-the-apps-on-the-server)).
Custom resolutions configured only on the Worker may change while devices hold writes still to send. Built-in policies declared on a column are part of its manifest. The descriptor `scalar/v1/<kind>/<resolver>/<rules>` uses an empty resolver for the default behavior and comma-separated `keyword=value` pairs in canonical order. It is absent when both the resolver and the rules are unspecified. See [input validation](/docs/sdk/validation).

## What each side does with it

- A device keeps, with each actor it holds, the manifest it last caught
  up under. When the app's manifest is another (the app was updated), it
  takes the actor whole, with its outbox kept where the new manifest only
  adds to the old, and reset where it does not
  ([Contracts that differ](/docs/spec/connecting#contracts-that-differ)).
- A device sends its digest in hello ([hello](/docs/spec/connecting#hello)).
- An actor holds its own manifest and those of earlier builds that the
  app has told it to take. A hello with any other digest is answered
  *incompatible*, and a socket whose digest it no longer takes is closed.
- A device never sends a column its manifest does not have, and drops a
  column it receives and does not know. An actor rejects a row change
  that names a table or a column its own manifest does not have.

## A manifest an actor may take

An actor may take an older manifest beside its own only where the two
differ by: tables the older lacks; and columns the older lacks, each
nullable. With any other difference the device and
the actor would read the same row change differently. Changing a declared resolver or constraints changes the field format. Worker-only resolution functions stay outside the manifest.
