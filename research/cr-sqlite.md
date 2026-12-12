# cr-sqlite

Read: vlcn.io/docs/cr-sqlite/crdts/table-crdts. The page says little of
the mechanism; what is below about causal length is from memory and was
not verified.

## Deletes and making again

A row's lives are counted (a causal length): odd is alive, even is
deleted, and the greater count wins. A deleted row can be made again by
raising the count.

## Taken and not taken

- Not taken. A count gives two devices that make the same new row the
  same name for it, which random bytes do not. But a device that makes a
  row the server already holds under a later count still has to learn
  that, and a device must remember the count of keys it no longer holds.
  Mofu names each life with random bytes and lets the row list the
  generations of inserts that met it.
