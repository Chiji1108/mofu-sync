# Mofu Sync

Sync for apps that keep their data in SQLite, with Cloudflare Durable Objects
as the server.

The app keeps its own database and its own library (SeaORM, SQLiteData,
Room). Mofu adds the plumbing that carries changes between the device's
SQLite and a Durable Object's.

Nothing is implemented yet. The design is in [DESIGN.md](DESIGN.md), and what
a device and a sync actor say to each other in [PROTOCOL.md](PROTOCOL.md).
