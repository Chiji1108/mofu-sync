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
  delete; a row made again under a key just deleted;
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
- an insert of a deleted key is answered *gone*; of a forgotten key, makes
  the row, and reaches every device;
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
