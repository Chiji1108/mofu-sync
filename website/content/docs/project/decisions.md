---
title: Decisions
---

What has been decided, why, and what was weighed and left. Newest first.
Until version 1 an entry is edited where it stands when the decision
changes, so the page says what holds now. From version 1 on, a decision
is changed by a new entry above it. What is not yet decided is on [Open questions](/docs/project/open-questions).

| Decided | Why | Left aside |
| --- | --- | --- |
| **The truth is the tables; the change log is handed on, outside the actor, as an outbox** ([Downstream](/docs/architecture/downstream)) | A write outside the actor cannot join its transaction, so sync may rest on nothing but the Durable Object | Event sourcing in full, the tables rebuilt from a log |
| **Layers outside the actor are optional: copies (R2) recommended, a stream (K2) when something reads it, projections and history the app's choice** | Copies take cost away; an unread stream only adds it | All of them on by default |
| **A projection and a history promise different things.** A projection that misses a record takes the actor whole; a history cannot, so it is either one that may have gaps, each on record, or a whole one the actor feeds itself and will not trim past | The actor holds the latest state, not the changes that led to it | One guarantee for both; calling a history fed from the stream an audit log |
| **The actor says what it skipped, and that it was born or ended**, as records of their own; each place it hands to has its own *handed through*; the stream's format has its own number | A gap inferred from the next entry is never found for a quiet actor; one number for two places hides the one that fails | A heartbeat from every actor |
| **A reader of the stream is a device that holds everything**: it applies entries by the one rule and starts from the actors, not from the stream | No second way to apply a change; the stream keeps records for 30 days at most | Rebuilding a reader from the stream alone |
| **There is no answer to a batch.** What it did, and what became of each change, come down the one line; every message that names a batch says the last one applied | Three cases (a lost answer, a database put back from a copy, a server that is another) became one rule | An answer kept and sent again in welcome |
| **A device says whose rows it holds** when it connects | The server remembering each database's last identity failed when a connection was cut mid-restart; the model found it | The server keeping the identity |
| **Starting over sends only tables held whole; a device away for long is not skipped ahead** | One way to come to hold a partition: ask for it | Cutting the change log to the newest page of each partition while catching up |
| **An operation needs no row on the device** | Rows kept only for their operations needed rules for restarts, for ranges let go and for lost parents | Keeping such rows, and asking for them by key before pushing |
| **The server is designed for Cloudflare Durable Objects, and is not held back for another host.** A host that can give the same (Rivet Actors, perhaps) may get a binding; the protocol names no host | The server can use what Durable Objects give (hibernating sockets, alarms, their storage) as it is, and the headline already says so | Keeping to what every actor host has in common; ruling other hosts out |
| **A row lists the generations of inserts that met it**; nothing in a device's log is renamed ([Confirmed and pending](/docs/architecture/confirmed-and-pending#what-the-model-settled)) | Renaming needed the device to learn that its insert met a row, by a message that can be lost | Renaming on the answer; a count of a row's lives (cr-sqlite), which still needs renaming |
| **An edit on top of an unanswered edit is judged against that edit** | A device writing alone must get what its app saw | Judging it against what the server last sent, which makes a device conflict with itself |
| **What a device shows is worked out**: confirmed state, the log on top, one rule for applying on both sides, one line down | Mixing received values into edited rows took a rule for each case, and reading and a model kept finding holes | Mending each case; holding back what is received while there is something to send (PowerSync) |
| **The rules are checked by a model** in TypeScript with fast-check, before they are written as protocol | Reading found 18 holes in two passes and could not say when to stop | TLA+ (a second language to keep in step); XState (draws machines, checks nothing here) |
| **What always holds and what can go wrong are written first**, and a feature is weighed by them ([What always holds](/docs/architecture/invariants), [What can go wrong](/docs/architecture/failure-model)) | They are what the model checks and what its steps stand for | |
| **Mofu keeps no history.** Entries removed from the change log may be handed to the app; a restart may one day start from a stored copy ([Reserved](/docs/spec/reserved)) | A device far behind takes the actor whole, which is bounded by its size. The change log must be written in the batch's transaction, which R2 cannot join | The change log in R2; the log as the source of truth |
| **A generation is 8 random bytes made by whoever inserts the row** | A device must name a row's life before the server has answered | The row's arrival as its generation, known only after the answer |
| **A key can be used again; a generation cannot.** Updates and deletes name a generation | A key of the app's own (a reaction: message, person, emoji) is deleted and made again | "A key is never used twice", which pushed a flag column onto the app |
| **Hiding a row on the device is for taste, not for keeping it from someone.** Rows kept from an identity are not sent ([Access](/docs/architecture/access)) | A row that arrived can show in a widget, a search, an older build | Filtering on the device for blocks |
| **A row's place is fixed when it is made**: its partition, the row it goes with, whom it is kept from ([Where a row belongs](/docs/architecture/placement)) | A place that cannot change needs no working out when a row changes | Syncing by a condition on columns that change |
| **A key may be several columns** | The app's tables stay the app's | Joining the columns into one on the app's side |
| **What a device holds of a table is a partition and a range of it**; "full" and "paged" are two cases | One mechanism where two were growing | A separate mechanism for filtered tables |
| **The headline names Durable Objects**, and the data libraries by name | The hardest requirement is the server; "your SQLite" promised more libraries than three | "Your SQLite. Now in sync." |
| **Mofu is not a data library.** It sits inside SeaORM, SQLiteData or Room, and says what a library must be ([Packages](/docs/architecture/packages)) | The promise is "no new data layer", not "any database" | SwiftData and Core Data, which keep their own tables |
