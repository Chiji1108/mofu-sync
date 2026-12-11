---
title: Device state
---

In the app's database, for each actor it syncs:

- **actor id**: the id of the actor it was last welcomed by. None at first.
- **cursor**: the version up to which it has everything. 0 at first.
- **column versions**: for each value column of each row, the version the
  actor gave with the value the device last wrote there. None for a row the
  device made and has not had answered.
- **waiting marks**: what the app has changed and Mofu has not yet sent. A
  mark names a row and says one of: the row was inserted; these columns were
  updated; the row was deleted. A mark holds no values. With each updated
  counter it holds the amount added so far.
- **the batch in flight**, if there is one: its number, and the exact push
  message that was sent, values included. At most one batch is in flight per
  actor. The rows and columns it names count as marked until it is answered.
- **batch number**: counted up from 1 per actor.
- **arrivals**, for each row of a paged table: the row's arrival, as the
  actor gave it. None for a row the device made and has not had answered.
  It is what says which held range a row lies in.
- **held ranges**, for each paged table: the ranges within which the device
  has every row the actor has. Once the device has caught up, the newest of
  them reaches its cursor and grows with it: that one is the **head**.

A column is *marked* while a waiting mark or the batch in flight names it.
While a value column is marked, the device does not write what it receives
for it ([What the device does with it](/docs/spec/receiving#what-the-device-does-with-it)), neither the value nor the version. So the version it
holds for a marked column is the version of the value the app's edit was
made on.

How the waiting marks combine:

- amounts added to a counter add up;
- an update to a row with a waiting insert adds nothing: the insert will
  carry the row as it is when sent;
- a delete replaces the row's waiting update marks;
- a delete of a row with a waiting insert removes both: the actor never
  heard of the row.
