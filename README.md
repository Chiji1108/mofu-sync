# Mofu Sync

**Your SQLite. Now in sync.**

Mofu Sync adds sync to the SQLite database your app already has. Keep your
tables, your library (SeaORM, SQLiteData, Room) and your queries. Mofu
carries the changes between the device and a sync actor: a Cloudflare
Durable Object with a SQLite of its own.

Nothing is implemented yet. [The design](website/src/content/docs/design/index.md) and
[the protocol](website/src/content/docs/protocol/index.md), which says what a
device and a sync actor say to each other, are the pages of the site in
[`website/`](website/), published at <https://mofusync.dev>.
