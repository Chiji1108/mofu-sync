# Research

Notes on how other sync engines handle what Mofu handles, read to find
what was hard for them and what a server made of Durable Objects lets
Mofu leave out. Not published on the site: these are readings of other
people's documents and can be wrong or out of date. What Mofu takes from
them is written, with its reason, in the design pages and in
`website/content/docs/project/decisions.md`.

The [native SDK design note](native-sdk.md) connects the four-language
ORM, reactive requests, domain types and HTTPS transport to their sources
and to working examples in this checkout.

The comparative readings below were made on 2026-12-12
through an agent that fetched and summarised the pages, so wording is not
quoted and details should be checked against the source before being
relied on.

| Note | Read for |
| --- | --- |
| [syncular.md](syncular.md) | The closest design: its written protocol and conformance scenarios |
| [replicache.md](replicache.md) | Confirmed state and pending changes; learning of confirmation from the pull |
| [powersync.md](powersync.md) | Holding back downloads while there are uploads |
| [cr-sqlite.md](cr-sqlite.md) | Making a deleted row again |
| [electric.md](electric.md) | Read-path sync with the write path left to the app |
| [watermelondb.md](watermelondb.md) | Pending changes marked on the row itself |
| [triplit.md](triplit.md) | An outbox and queries by sync status |
| [turso.md](turso.md) | Rolling back and replaying at the level of the database file |
| [partykit.md](partykit.md) | Presence, broadcast and Yjs on Durable Objects (its own headings) |

Every note but the last has the same headings: the write path; confirmed and pending;
deletes and making again; partial sync; what its documents say is hard;
what Mofu leaves out because of Durable Objects; taken and not taken.
