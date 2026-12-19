# Mofu Sync

**The missing sync layer for Durable Objects.**

A local-first sync engine: server-authoritative, one sync actor at a
time.

Mofu Sync keeps the SQLite on a device in step with a sync actor: a
Cloudflare Durable Object with a SQLite of its own. The app reads and
writes on the device, with or without a connection, and Mofu carries the
changes between the two.

On the device Mofu is not a database and brings no query API of its own.
It sits inside the data library the app already uses (Drizzle, SQLiteData,
Room or SeaORM), so the models and the queries stay as they are.

Nothing is released yet. The server and the browser's client are built in part
([what is there](website/content/docs/reference/packages.md#built)). [The design](website/content/docs/index.md) and
[the protocol](website/content/docs/spec/index.md), which says what a
device and a sync actor say to each other, are the pages of the site in
[`website/`](website/), published at <https://mofusync.dev>.
