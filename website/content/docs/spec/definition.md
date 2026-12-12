---
title: Definition
---

Device and actor agree on more than the messages: which tables are
synced, and of each its key, its partition column, the parent its rows
follow, its mode, and the kind and rule of every column
([Terms](/docs/spec/terms)). That agreement is a **manifest**
([the design](/docs/architecture/definition)).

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
| partition by | the partition column, if the table is partitioned |
| paged | whether the table's mode is paged |
| follows | the parent's table, and the columns that hold the parent's key, in that key's order |

A column:

| Field | Meaning |
| --- | --- |
| name | the column's name |
| type | what SQLite stores: integer, real, text or blob |
| nullable | whether it may be null |
| rule | *last*, *reject* or *server* for a value column; *counter*; or *merge* |
| format | for *merge*: the name of the document's format |

*server* is the rule the other pages call a function: the actor has the
function, and the manifest says only that there is one.

A manifest is a protobuf message, `mofu.v1.Manifest`
(`packages/definition/proto`). Its **digest** is the first 8 bytes of
the SHA-256 of that message, written with its fields in the order of
their numbers, a field that holds its default left out, its tables in
the order of their names, and each table's columns in the order of
their names. Only what generates a device's definition and the actor work a digest
out; a device says the one it was given.

## What each side does with it

- A device keeps, with each actor it holds, the digest it last caught up
  under. When its manifest's digest is another (the app was updated), it
  gives up that actor's cursor and takes the actor whole, so that
  columns it used to drop arrive.
- A device sends its digest in hello ([hello](/docs/spec/connecting#hello)).
- An actor holds its own manifest and those of earlier builds that the
  app has told it to take. A hello with any other digest is refused.
- A device never sends a column its manifest does not have, and drops a
  column it receives and does not know. An actor rejects a row change
  that names a table or a column its own manifest does not have.

## A manifest an actor may take

An actor may take an older manifest beside its own only where the two
differ by: tables the older lacks; columns the older lacks, each
nullable or with a default; and the rule of a value column, among
*last*, *reject* and *server*. With any other difference the device and
the actor would apply the same row change differently.
