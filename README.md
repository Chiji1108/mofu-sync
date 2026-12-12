# Mofu Sync

**Keep your data library. Add sync.**

Mofu Sync adds sync to an app that keeps its data in SQLite through SeaORM,
SQLiteData or Room. It is not a database and brings no query API of its
own: it sits inside the library the app already uses, so the models and
the queries stay as they are. Mofu carries the changes between the device
and a sync actor: a Cloudflare Durable Object with a SQLite of its own.

Nothing is implemented yet. [The design](website/content/docs/index.md) and
[the protocol](website/content/docs/spec/index.md), which says what a
device and a sync actor say to each other, are the pages of the site in
[`website/`](website/), published at <https://mofusync.dev>.
