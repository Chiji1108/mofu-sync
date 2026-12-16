---
title: Test vectors
---

A vector gives a starting state, what happens (edits, messages in a given
order, a crash, a reconnect) and the state every party must end in: the
actor's rows, each device's confirmed rows, each device's outbox, and what
the app of each sees and was told.

Vectors are written by the
[model](/docs/architecture/confirmed-and-pending#how-it-is-checked), not by
hand: each fixed history in its tests is kept as a file in `vectors/`,
with the steps taken and the state they end in. A history the model has
failed on, cut down to its shortest, becomes a fixed test and so a vector.
What a step is, and what a file holds, is in `vectors/README.md`.

The files there are a first set and not every case below. They are in the
model's terms: a step says that a message was read, not what its bytes
were, and a file holds the state at the end of a history only
(for attachments, also what each device was answered). Vectors of
encoded messages come with the first implementation.

When two changes meet:

- two devices change the same column;
- two devices change different columns of one row;
- an edit made offline long ago arrives after a newer one;
- a column is edited again while its batch is in flight;
- a column is edited while the device is catching up, both after its new
  value has arrived and before;
- a batch whose message was lost, and a newer change by another device;
- what the app sees at each step is the confirmed rows with the outbox on
  top.

Column strategies:

- under each resolution, an edit that is in conflict and one that is not;
- the value a column holds written to it again: the device records nothing;
- under *latest edit*, the edit made last arrives first, and the other is
  *rejected*; two made at one time, and the one that arrives last stands;
- the value held written again, later, by a device that had not seen it, and
  an edit made between the two by one that had: the first stands;
- an edit made knowing of another, on a device whose clock is behind: it
  stands, and one made before both does not;
- an edit time ahead of the actor's clock;
- two inserts of one key, a write of the app's on the server and a column
  restart, each under *latest edit*;
- a column whose resolution becomes *latest edit* while it holds a value;
- under *max*, two writes of one column in one batch, the greater first:
  the greater stands;
- a write that is resolved to the value held: *applied*, no version, no
  one told of a change, nothing sent to another socket, and the batch
  confirmed;
- under *first*, two devices that write an empty column while apart, the second to
  arrive, and one that writes it knowing of the value held: all are *applied*,
  and the first to arrive stands. A null written to it changes nothing. A column that
  is never null holds what its row was made with;
- a write of the app's on the server to a *max* column, lower than the
  value held: it stands;
- a set written by two devices while apart: what each put in is in, and
  what each took out is out;
- a contract whose only difference is a column's resolution has the same
  digest;
- two edits of one column in one batch are not in conflict with each
  other;
- an edit made on top of an edit in flight is judged against that edit
  once it is confirmed: applied where the actor took the first as sent;
- under *reject*, an edit made on top of a refused edit is refused too;
- an edit made while the device's batch before it is in flight, to a column that another device wrote before
  that batch was applied, is in conflict: only what the batch itself wrote is the device's own;
- an edit of a row made by the in-flight batch, which the device does not hold once that is confirmed, is not in conflict, and is where another has
  written the column since;
- a row deleted and made again twice before any of it is sent is the last that was made;
- under *server*, a second edit made while the first is in flight is
  merged again, and nothing of the other device's is lost;
- a value corrected by the app's check, edited again while in flight;
- an edit rejected by the app's check, then made again, is not in conflict;
- an insert that meets an existing row, under each rule;
- a device that is the only one writing ends with what its app saw;
- the conflicts reach the app.

Counters:

- two devices add to one counter;
- a value arrives before, and after, the batch that adds is confirmed:
  the app sees the confirmed value plus what is in the outbox, never an
  addition twice;
- an addition whose message is lost; an addition that is rejected;
- the app adds again while an addition is in flight;
- the actor sets a counter while a device has additions unconfirmed;
- an insert that meets an existing row adds its counters;
- a value sent for a counter, and an amount sent for a value column;
- a sum that does not fit.

Columns that merge. The vectors use a format of their own, so that no
library is needed to run them: a document is a set of integers, merged
by union.

- two devices write one document while apart: it holds both, and no one
  is told of a conflict;
- a merge payload arrives while a device has its own write unanswered: it goes
  into the confirmed document, and the app sees both;
- the app writes again while a write is in flight: what was sent is not
  lost, and nothing the actor holds is sent as new;
- a push made again after the app wrote the column once more carries
  both, and merges to the same;
- an insert that meets an existing row merges its document into the
  row's;
- a write into a row deleted meanwhile is *gone*;
- a write the check refuses leaves the app with the confirmed document;
  refused while a later write waits, it goes again with that write;
- a merge payload the format does not read is *rejected*;
- the actor merges a merge payload itself while a device has a write unanswered;
- a full resync and a page carry the document whole.

The outbox:

- several edits to one column may be one value in the batch, with the
  same result as sent apart;
- an insert and later updates; updates and a delete; a row deleted and
  made again is a delete and an insert, of two generations;
- an insert and a delete are sent as both: where the insert meets a row,
  the delete is of that row;
- an in-flight batch loses an operation (its table is removed) before it
  is sent again;
- a seq is never given twice.

Arriving once:

- a batch read from a socket that should have been closed is not applied;
- a push read twice from one socket is applied once;
- the app stops just after sending a batch;
- the actor applies a batch and the socket closes before the device reads
  what it did: catch-up brings it, with its batch result;
- the same, where the tombstones no longer reach back: a full resync names
  the batch, with its batch result;
- the same, where the batch changed nothing;
- the device stops between two messages;
- a batch sent again after the app was closed is made from the outbox and says
  the same;
- a device that has caught up never sends a batch the actor has applied;
- outboxs, batches and cursors of two actors do not mix.

Deleting and starting over:

- a device offline updates a row that was deleted meanwhile;
- an update and a delete of one row, in both orders;
- a change is applied while a device is resynced;
- a full resync keeps the device's unsynced columns and its outbox, and the app
  sees its rows until the actor's arrive;
- an actor made anew, with a version above the device's cursor;
- an actor restored that has since passed the device's
  cursor: it has read its epoch and has another id, and the device
  is reset and resynced;
- an actor that raised its epoch and goes on until it goes back: what it
  applies and sends meanwhile is under the epoch before;
- an actor that raised its epoch and was stopped before it went back: it
  is another actor with the same rows, its open sockets are closed, and restored after, its
  epoch is raised again;
- a client id the actor has not seen;
- a full resync cut short, after a reset, is begun again;

Reset:

- an actor restored, met with an outbox: every operation is handed to
  the app as *reset*, none is sent, and the app sees the actor's rows;
- the same with an in-flight batch that the actor had applied before the
  moment it was restored to: its operations are told *removed*, and
  nothing is applied twice;
- an insert made after a reset, of a key deleted on the new actor at a
  version lower than the device once saw: *gone*;
- a payload column written between the welcome and the actor's rows: what
  the reset took out is not sent with it;
- a device that has never been welcomed keeps its outbox on first meeting
  an actor;
- a reset for one actor leaves the outbox of another as it was.

A database set back:

- set back to before a batch the actor has applied: nothing is sent or
  received. Going on as a new client, every operation is told *removed*,
  and an amount added before is not added twice;
- the same, where the device has since given more seqs than the actor has
  seen;
- set back to where the actor has applied nothing of its since: it goes on
  as it was;
- set back, and the actor restored: it is found before the device is reset.

Letting go of an actor:

- with an operation not sent, with one in flight, with an attachment not stored, with
  one refused as *too large*: it is not let go of, the app is told which, and every row, operation,
  attachment and cursor is as it was;
- with nothing unanswered, and every attachment it made stored: no row, and no attachment, of the actor's is left;
- a write made by another connection as it is let go of: either the write is there first and it is
  not let go of, or it is made after, and is in the outbox;
- the device stops before the transaction commits: every attachment is there; after it commits and before
  the bytes are removed: they are removed when it next starts;
- where the app says it may be lost, with an in-flight batch and operations after it: *removed* of the first, *reset* of the
  others, and no row of the actor's is left;
- taken up again: the actor is taken whole, and a batch made then is
  applied though its client has had batches applied before;
- another actor's rows and outbox are as they were.

Contracts:

- a hello whose contract the actor does not take: *incompatible*; the
  outbox is kept, nothing is pushed, and the device tries again;
- an actor that starts with another contract closes a socket it would not
  welcome now, before reading a push from it or sending it a change;
- an app updated to a manifest that only adds: the actor is taken whole,
  and the outbox is sent;
- an app updated to a manifest under which a column has another
  representation: the device is reset for that actor;
- a server gone back to an older contract answers a newer app
  *incompatible*; deployed again, it takes the outbox once;
- a device that has never pushed reconnects and is not resynced.

Paged tables:

- a device takes up a table that is not partitioned as its one partition;
- a device away while rows arrived: its head goes on, and it has them all;
- a row inside a held range is edited, and deleted, while the device is
  away; the same for a row outside every held range;
- an update arrives live for a row the device does not hold;
- older pages asked for until the range starts at 0;
- a row brought in by its key far from the head: older pages go on from
  the head, until the two ranges become one; a key of no row;
- older rows and a key wanted while the device is away are asked for when
  it is back;
- a place far from the head is read on from, both ways: what is between it and the head is not held, and a change there is passed
  over; the two ranges become one; a place that is 0, and one greater than any version;
- a place wanted while the device is away is asked for after a full resync;
- a page that comes between parts: a row in it that has been written since, one that arrived after the cursor, and one of those that has gone again;
- rows asked for by key far from any held range are kept current
  afterwards, across a reconnect too;
- a full resync sends nothing of a paged table; the device takes it up again
  and holds its newest page, and no other it held;
- the device's insert meets a row another device made long ago, outside
  every held range: once confirmed the device does not hold it;
- a range is let go while the outbox names one of its rows: the operation is
  sent and applied, and the app does not see the row;
- the device's own insert is inside its head once confirmed;
- a range let go and asked for again.

Partitions:

- a device takes up a partition: the newest page is its head, and an
  insert that arrives before the page is passed over and is in the page;
- a full partition is asked for until its range starts at 0;
- an insert into a partition the device does not hold is passed over; an
  update and a delete of such a row do nothing;
- two partitions of one table, one held and one not, changed in one
  transaction;
- a full resync sends nothing of a partitioned table, and the device takes up its
  wanted partitions again;
- an update that changes the partition column is rejected; one that
  carries the value held is applied;
- an insert that meets a row of another partition is rejected;
- the device's own insert into a partition it does not hold is seen by
  the app until confirmed, and not after, with the rows that follow it;
- a partition let go, taken up again before the first page has arrived,
  and after.

Rows that follow a row:

- an insert whose parent the device has is kept; one whose parent it does
  not have is passed over;
- a page carries the rows that follow its rows, and those that follow
  them;
- a delete of a parent deletes the rows that follow it on the actor and
  on every device, and no tombstone is recorded for them;
- an insert that names a missing parent is *gone*: a parent never made,
  one deleted, and one whose tombstone has expired;
- a parent and its row inserted in one batch; the parent rejected;
- a parent deleted on the device while an insert of a row that follows
  it is unsent, and while it is in flight;
- a range let go takes the rows that follow its rows;
- an update that changes a column naming the parent is rejected;
- a parent deleted and made again under its key before the delete is
  sent: the rows that followed it are gone on the actor and on every
  device;
- an insert of a row that follows a parent since deleted and made
  again names the old generation and is *gone*;
- a parent's insert meets a row, and an insert of a row that follows
  it, in the same batch and in the next, lands under the row it was coalesced into;
- a row that followed a parent is deleted alone; the parent is then
  deleted and made again, with the row under it: the row is applied.

A column restarted:

- a counter, a value column under *max*, a set and a merging column are
  each restarted: what the server put there stands, and a write made
  before, arriving after, is *reset*;
- a write made on the new generation is resolved as ever;
- a device that receives the column's new generation no longer shows
  what its outbox holds for the old one, and takes nothing out until
  the actor answers;
- a column restarted with the value it held: the version moves and every
  device is sent the generation;
- a restarted document is put in place of the old one on every device,
  and a merge made after carries nothing written into the old one;
- an insert that meets a row leaves a restarted column as it is and
  writes the others;
- a full resync, a page and catch-up each carry the column generations.

Rows that exclude an identity:

- a row that excludes an identity reaches none of its sockets: live, while
  continuing, in a full resync, in a page, and asked for by key (*gone*);
- the same for its updates and its delete, and for the rows that follow
  it;
- a message all of whose changes are kept is sent empty, and the device's
  cursor moves;
- a message of which some changes are kept;
- the writer's other devices receive the row;
- a check that excludes the writer's own identity is *rejected*, by a list
  that names it and by a list of others that leaves it out; the row is
  not made;
- a row visible to some identities only reaches no other, one that signs
  in later included;
- an insert that meets a row with another visibility is *rejected*, and
  with the same is coalesced;
- a page whose rows all exclude the reader is empty, its range is held,
  and the reader reaches the oldest row by asking on;
- an insert, an update and a delete of a row's key by an identity the
  row excludes are all *gone*;
- a row that excludes an identity still excludes it when the app's rule changes;
- a row that follows a row that excludes an identity, and one that adds
  an identity of its own;
- a delete of a parent removes the rows that follow it and exclude
  the sender;
- a database that says hello under another identity is resynced: it loses
  the rows that exclude the new identity, and gains those that excluded
  the old;
- the same, where the socket closes before the full resync is read: the next
  hello is resynced again.

Generations:

- a row deleted and made again on one device: with the delete confirmed;
  in flight; unsent;
- a row deleted on one device and made again on another that had received
  the delete; on another that had not, which is *gone*;
- an insert recorded before a delete it never heard of, sent after the
  row was made again by someone else: it meets the new row;
- an update and a delete in flight for a generation deleted elsewhere,
  with the row made again elsewhere before they arrive: both are *gone*,
  and the device ends with the new row;
- two devices make one key under two generations: the second meets the
  first, the row lists both, and the second device's later operations
  land on it, in the same batch and in later ones;
- the same, where the message that confirmed the insert was lost;
- an insert in flight meets a row, and the app deletes the row and makes
  it again before the batch is confirmed: the delete lands on the row it
  was coalesced into, and the new insert is made after it;
- a write of the app's on the server makes a row again, and an update in
  flight for the old generation is *gone*;
- a row made again has a new arrival version, a new placement and none of the rows
  that followed the old one;
- what the app reads as a row's arrival version, in a paged table and in one held whole: none for an
  insert not confirmed; the actor's once it is, though no column of the row
  changed; none again once the app deletes the row and makes it again, and
  the new one's when that is confirmed; as it was, where a delete is
  refused. Gone with the row: at a delete, at a range or an actor let go, at
  a full resync that does not hold the row;
- one key in two actors of one device: each has its own arrival version;
- whether a row is pending: from the app's write, through sending, until its batch
  is answered, whatever the result; still, where the app wrote it again
  after the batch was made; not where only another row, or the same key in another actor, was
  written; none after a reset;
- which actors have something unanswered: one whose only operation is a delete, and one
  whose row was let go of with its partition, among them;
- a wait for what was written so far: it ends though the app goes on writing; only after the last
  batch that holds any of it is answered; where the answer is that a change was *rejected* or
  *gone*; at a reset; at once where nothing waits; and not for another actor's operations;
- an insert of a key whose tombstone has expired makes the row whatever the
  device knew;
- a synced row deleted, made, deleted and made again before anything is
  sent: every operation is applied;
- a row made and deleted on one device, unsent, while another makes the
  same key: the first device's delete is of the other's row;
- an addition in flight for a generation deleted and made again elsewhere
  is not added to the new row's counter;
- an insert recorded under an actor since restored does not
  count as knowing of a delete made after the copy.

Catch-up and tombstone expiry:

- a device catches up and ends as one that was
  connected all along: edits, inserts, deletes, and a row made and deleted
  while it was away, of which it is sent nothing;
- a value written twice while a device was away: the last alone is sent;
- a row deleted and made again while a device was away, hidden from it
  before, now, both or neither;
- a row that follows one by a generation coalesced while the device was
  away;
- a document changed while a device was away, which has edits of its own
  still to send;
- an edit that waits while catch-up confirms the batch before it, of a
  column another has written since;
- catch-up cut off before it is read: the device's rows and cursor are as
  they were, and a row made before the cut and deleted after it is not on
  the device;
- a row deleted, made again and deleted again while a device was away: it is told of the life it had, and of no other;
- a device with a cursor before *expired through* is resynced, and keeps its outbox;
- a transaction, a catch-up and a full resync of more than one message holds: parts with
  *more* on all but the last; a device applies them at once, and nothing of them
  where its socket closes before the last;
- a row made with one that follows it, deleted and made again, all in one batch: no device is told of the row that followed, and none has it;
- rows written, deleted and made again between two parts: the device ends as the actor is at the last;
- tombstones that had expired before the parts began do not stop them; ones that expire meanwhile, past where they had come to, do;
- a write of the app's on the server is sent like a batch's; one that
  inserts a tombstone makes the row;
- a push read from a socket after the same client has said hello on
  another is not applied; read before, it is applied, and not again
  when it is sent on the next;
- an earlier socket is closed though the new hello is answered
  *incompatible*, and who was present on it is gone for the others;
- tombstones expire after catch-up was sent and before it is read,
  and the socket closes;
- `since` answered with the whole: the receiver removes what it no longer
  holds;
- `since` asked from a moment of another epoch is answered with the whole;
- two answers of `since` asked from one moment, a row made in the first and deleted
  by the second: the second is not taken, and the row is not left behind;
- a tombstone expires by age alone;
- an update to a row whose tombstone has expired is *gone*;
- an insert of a tombstone made without knowing of the delete is
  *gone*; of a key whose tombstone has expired, makes the row, and reaches every device;
- a batch result has been dropped: the app is told *removed*, and
  the batch is not applied twice, its additions to counters included.

Rules, shapes and the app:

- a change rejected, and a change corrected, by the app's check;
- an identity whose access is taken away while connected;
- a device that was offline while its person was removed and let in again: what the
  actor had applied is told as it was answered, and the rest *reset*;
- devices of an older and a newer manifest in one actor; a device whose
  manifest the actor does not take is refused; a device whose manifest
  changed takes the actor whole;
- the digest of a manifest, given its bytes;
- the largest and smallest integers that may be synced, blobs and nulls
  arrive unchanged; an integer one beyond, and NaN, are *rejected*;
- a table keyed by several columns: an insert, an update and a delete; two
  rows that share all but one column of the key; a tombstone answered
  *gone*;
- a change applied from the actor is not recorded as the app's;
- a write from another connection or process is sent.

Presence and broadcast:

- a presence reaches every other socket with the identity the actor
  holds for the speaker, and not the socket that said it;
- a socket welcomed later is sent each presence there is, after welcome;
- a presence said again replaces the last; said as nothing, it is taken
  away;
- two speakers of one socket are two presences;
- a socket closes: every socket that was sent its presences is sent that
  they are gone;
- a presence that excludes an identity reaches none of its sockets, a new
  one included; when it excludes one who had the last, that one is told it is
  gone;
- a device reconnects: it has forgotten the others, is sent them again,
  and says its own again;
- an event reaches every other welcomed socket once, and none that
  connects after;
- an event said while not connected is never sent;
- a `say` the check refuses reaches no one;
- an event of the app's on the server reaches every socket, with no
  identity;
- nothing said changes the actor's version or a table.

Attachments (a first twenty-one are in `vectors/attachments/`, written by a
model of their own, `packages/model/src/attachments.ts`. Not every case
here is among them. The model has no identity that may not connect, no
limit on a size, no length of a part, no storage that fails to answer, no
outbox, and no text of a reference, so it cannot write those as it is):

- the parts of a file of one byte, of exactly two parts, and of two parts
  and one byte;
- a reference with a member too many, an id that is not 32 hex digits,
  a size of 0, and one of 4,097 bytes: each *rejected*;
- a change that references an attachment the actor does not have, one
  with another size, and one the sender was
  neither granted nor shown: each *rejected*; one that references an
  attachment only granted: *applied*;
- a reference copied from a visible row into another row: *applied*,
  with nothing sent to storage;
- `attach` for an id another identity has: refused as *taken*; over the
  app's limit: refused as *too large*; again for a grant: the same upload
  id;
- a part sent by an identity the attachment is not granted to: 404; one
  of another length: 400; one sent twice: 204 and the same mark; any part
  or read by an identity that may not connect: 403;
- completed with a mark too few: 400, and the upload is still open; with
  a mark storage did not give: 409, and `attach` has another upload id;
- the actor stopped after storage completed the upload: completed again,
  204, and no part is sent again;
- an upload storage has ended: the next part is answered 409, and
  `attach` has another upload id;
- an upload given up found gone once more: the one begun since stays;
- storage that does not answer: 503, and the upload is as it was;
- a part sent after the attachment is stored: the object is as it was;
- a read by the one it was granted to, by one shown it by a row, and by
  one with the id alone, of an attachment stored and of one only granted:
  the bytes, 409 or 404;
- `stored` to every socket whose identity may read it and to no other; a
  device away at the time asks when it is back; one told `stored` while
  it was asking, and answered 409, asks again;
- a grant left alone for the app's period: with no row, the id is gone;
  with a row, it is kept with its upload;
- an attachment released: a change that references it is *rejected*, and
  `attach` for its id begins another upload under another name;
- an actor restored to before a release has the attachment as stored and
  its bytes; one restored to before its upload was completed finds it
  at the first part sent; one restored twice deletes nothing until the whole period
  has gone by since the second;
- a device that loses its socket between two parts sends only those it
  has no mark of; one told another upload id sends them all;
- a device does not push while an attachment of the batch has had no
  `attached` on the socket, and pushes once it has: an upload id, with the
  bytes not sent; refused as *too large*, and the operation comes back
  *rejected*.
