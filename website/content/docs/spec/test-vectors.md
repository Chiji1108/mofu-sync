---
title: Test vectors
---

A vector gives a starting state, what happens (edits, messages in a given
order, a crash, a reconnect) and the state every party must end in.

When two changes meet:

- two devices change the same column;
- two devices change different columns of one row;
- an edit made offline long ago arrives after a newer one;
- a column is edited again while its batch is in flight;
- a column is edited while the device is catching up, both after its new
  value has arrived and before;
- a lost answer and a newer change by another device ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch));
- a change skipped because its column was waiting is not lost in the end.

Rules for columns:

- under each rule, an edit that is in conflict and one that is not;
- under *reject*, an edit made on top of a refused edit is refused too;
- under a function, a second edit made while the first is in flight is
  merged again, and nothing of the other device's is lost;
- a value corrected by the app's check, edited again while in flight: the
  next push carries the old base and meets the column's rule;
- a value corrected by the app's check and not edited again is not a
  conflict for the next edit of the same device;
- an edit rejected by the app's check, then made again, is not in conflict;
- an insert that meets an existing row, under each rule;
- the conflicts reach the app.

Counters:

- two devices add to one counter;
- a value arrives before, and after, the answer to a batch that adds;
- an addition whose answer is lost; an addition that is rejected;
- the app adds again while an addition is in flight;
- the actor sets a counter while a device has additions unanswered;
- an insert that meets an existing row adds its counters;
- a value sent for a counter, and an amount sent for a value column;
- a sum that does not fit.

The log:

- several edits to one column are one value in the batch;
- an insert and later updates; an insert and a delete; updates and a
  delete; a row deleted and made again is a delete and an insert, of two
  generations; a row made, deleted and made again before anything is sent
  is one insert;
- a batch in flight loses an operation (its table is removed) before its
  lost answer is read; before it is sent again;
- a seq is never given twice, with the clock standing still or set back.

Arriving once:

- a batch sent twice is applied once;
- the app stops just after sending a batch;
- the actor applies a batch and the socket closes before the answer;
- the device stops between applying changes and moving its cursor;
- a batch sent again after the app was closed is made from the log and says
  the same;
- logs, batches and cursors of two actors do not mix.

Deleting and starting over:

- a device offline updates a row that was deleted meanwhile;
- an update and a delete of one row, in both orders;
- a change is applied while a device restarts;
- a restart keeps the device's unsynced columns and its waiting rows;
- a row the device lacks arrives while continuing;
- an actor made anew, with a version above the device's cursor;
- a cursor ahead of the actor; a client id the actor has not seen;
- a database restored from a copy, the lost database having sent since:
  what the actor applied is removed from the log and not applied again,
  additions to counters included; what was never sent is sent once;
- the same, where the lost database had a change rejected;
- the same, with a batch in flight in the copy;
- an operation recorded after a restore, with the clock set back, before
  and after the device first connects;
- a new actor met with a batch in flight: the batch's operations are sent
  to it once;
- a restart cut short, after a restore and after a new actor, is begun
  again;
- a column waiting when a new actor is met goes out with base 0;
- a database restored, then edited before it connects, on a row with an
  operation the actor has applied: the addition is not made twice;
- a device that has never pushed reconnects and is not restarted.

Paged tables:

- a device away while less than a page arrived: its head goes on;
- a device away while more than a page arrived: a new head and a gap, and
  the changes to the rows left out are passed over;
- the gap filled from both ends until the ranges meet and become one;
- a row inside a held range is edited, and deleted, while the device is
  away; the same for a row outside every held range;
- an update arrives live for a row the device does not hold;
- a page arrives for rows of which some are waiting;
- *around* a key in a gap, at either end of the table, and for no row;
- rows asked for by key far from any held range are kept current
  afterwards, across a reconnect too;
- a row made on the device and not yet sent outlives a restart;
- a restart keeps only the newest page and the waiting rows, and the waiting
  rows outside it are asked for by key before the push;
- the device's insert meets a row another device made long ago, outside
  every held range;
- a range is let go while one of its rows is waiting;
- the device's own insert is inside its head once answered;
- many rows inserted, the answer lost, and more than a page arrived: each
  of the device's rows is in a held range;
- a row whose insert the actor applied is kept through a restart outside
  the newest page, and is asked for by key;
- a range let go and asked for again.

Partitions:

- a device takes up a partition: the newest page is its head, and an
  insert that arrives before the page is passed over and is in the page;
- a full partition is asked for until its range starts at 0;
- an insert into a partition the device does not hold is passed over; an
  update and a delete of such a row do nothing;
- two partitions of one table, one held and one not, changed in one
  transaction;
- a device away while more than a page arrived in one partition and less
  in another: a new head for the first only;
- a head named for a partition the device does not hold is passed over;
- a restart sends nothing of a divided table, and the device takes up its
  wanted partitions again; a waiting row of one outlives it;
- an update that changes the partition column is rejected and the device
  is given the value back; one that carries the value held is applied;
- an insert that meets a row of another partition is rejected, and the
  device ends with the actor's row where it holds that partition, and
  without the row where it does not;
- the device's own insert into a partition it does not hold is deleted
  once answered, with the rows that go with it;
- a partition let go, and taken up again.

Rows that go with a row:

- an insert whose parent the device has is kept; one whose parent it does
  not have is passed over;
- a page carries the rows that go with its rows, and those that go with
  them;
- a delete of a parent deletes the rows that go with it on the actor and
  on every device, and no deleted key is recorded for them;
- an insert that names a missing parent is answered *gone*: a parent never
  made, one deleted, and one deleted and forgotten;
- a parent and its row inserted in one batch; the parent rejected;
- a parent deleted on the device while an insert of a row that goes with
  it is unsent, and while it is in flight;
- a rejected delete puts back the rows that went with the row;
- a range let go takes the rows that go with its rows;
- a waiting row whose parent is not received in a restart is kept until
  answered, then deleted;
- an update that changes a column naming the parent is rejected;
- a parent deleted and made again under its key before the delete is
  sent: the rows that went with it are gone on the actor and on every
  device; where the app's check rejects the delete, the insert meets the
  row and the rows that went with it come back with its answer;
- an insert of a row that goes with a parent since deleted and made
  again names the old generation and is answered *gone*;
- a parent's insert meets a row, and an insert of a row that goes with
  it, in the same batch and in the next, lands under the row it met;
- an insert that meets an old row outside every held range brings the
  rows that go with that row;
- a parent kept for its operations after its range was let go: once
  answered it is deleted with the rows that go with it;
- a rejected delete in a paged table puts the row back in its range.

Rows kept from an identity:

- a row kept from an identity reaches none of its sockets: live, while
  continuing, in a restart, in a page, and asked for by key (*gone*);
- the same for its updates and its delete, and for the rows that go with
  it;
- a message all of whose changes are kept is sent empty, and the device's
  cursor moves;
- a message of which some changes are kept;
- the writer's other devices receive the row; the writer's answer is as
  for any insert;
- a check that names the writer's own identity keeps nothing from it;
- an insert, an update and a delete of a kept row's key by the identity it
  is kept from: *gone*, *gone*, and nothing changed;
- a row kept from an identity stays kept when the app's rule changes;
- a row that goes with a kept row, and one that adds an identity of its
  own;
- more than a page arrived while a device was away, counted without the
  rows kept from it;
- a rejected delete, and an insert that met a row, answer without the
  rows that go with the row and are kept from the sender; a delete that is
  applied removes them all the same;
- a database that says hello under another identity restarts: it loses
  what was kept from the new identity, and gains what was kept from the
  old.

Generations:

- a row deleted and made again on one device: with the delete answered;
  in flight; unsent; answered in welcome before the device has caught up;
  answered before a restart that is under way;
- a row deleted on one device and made again on another that had received
  the delete; on another that had not, which is answered *gone*;
- an insert recorded before a delete it never heard of, sent after the
  row was made again by someone else: it meets the new row;
- an update and a delete in flight for a generation deleted elsewhere,
  with the row made again elsewhere before they arrive: the update is
  *gone*, the delete changes nothing, and the device ends with the new
  row, whichever of the answer and the changes reaches it first;
- the same with the device's own delete in flight: the row made again
  elsewhere is written, not skipped;
- a received delete of an old generation leaves the device's own new row
  and its insert alone;
- a column waiting for an old generation does not hold back the new
  row's value;
- two devices make one key under two generations: the second meets the
  first, takes its generation, and its later operations name it;
- a result for a generation the device has since deleted and made again
  writes nothing, a *gone* and a rejected delete included;
- a write of the app's on the server makes a row again, and an update in
  flight for the old generation is *gone*;
- a row made again has a new arrival, a new place and none of the rows
  that went with the old one;
- an insert of a deleted and forgotten key makes the row whatever the
  device knew;
- a synced row deleted, made, deleted and made again before anything is
  sent, and with the first delete in flight: the last insert is applied;
- a row that went with a parent is deleted alone; the parent is then
  deleted and made again by a device that never heard of it, with the row
  under it: the row is applied;
- a row made and deleted on one device, unsent, while another makes the
  same key: the first device receives and keeps the other's row;
- an addition in flight for a generation deleted and made again elsewhere
  is not added to the new row's counter;
- an insert that met a row, its answer dropped: the later edits to the
  row are removed when the actor's row arrives, and the app is told;
- an insert recorded under an actor since put back from a copy does not
  count as knowing of a delete made after the copy;
- an insert in flight meets a row, and the app deletes the row and makes
  it again before the answer: the delete lands on the row it met;
- a restart under way does not raise *seen through*.

The change log and forgetting:

- a device catches up from the change log and ends as one that was
  connected all along: edits, inserts, deletes, and a row made and deleted
  while it was away;
- a device catching up is sent the entry of its own batch whose answer was
  lost;
- the same, where that batch deleted a row another device had just
  updated: the device ends in the actor's state;
- a device with a cursor before *log start* restarts, and keeps its waiting
  rows;
- entries are removed by age, and by room; *log start* moves;
- a transaction that is not logged: every socket is closed and every
  device restarts;
- a write of the app's on the server is logged like a batch; one that
  inserts a deleted key makes the row;
- a push read from a socket after the same client has said hello on
  another is not applied;
- a device that is caught up misses a message and reconnects on the next;
- an update for a missing row while catching up is passed over (catching
  up cut short after a delete, then begun again);
- `since` answered with the whole: the receiver removes what it no longer
  holds;
- a deleted key is forgotten by age alone;
- an update to a row deleted and forgotten is answered *gone*;
- an insert of a deleted key made without knowing of the delete is
  answered *gone*; of a forgotten key, makes the row, and reaches every
  device;
- a lost answer that has been dropped: the device restarts and the batch is
  not applied twice, its additions to counters included.

Rules, shapes and the app:

- a change rejected, and a change corrected, by the app's check;
- an identity turned away while connected;
- devices of an old and a new schema number in one actor;
- the largest and smallest integers, blobs and nulls arrive unchanged;
- a table keyed by several columns: an insert, an update and a delete; two
  rows that share all but one column of the key; a deleted key answered
  *gone*;
- a change applied from the actor is not recorded as the app's;
- a write from another connection or process is sent.
