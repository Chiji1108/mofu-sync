---
title: Open questions
description: Decisions remaining before broad deployment.
---

## Existing databases and device recovery

- How should a browser distinguish cleared storage from a genuinely new device without durable storage outside the origin?
- Which existing migration systems can share ownership of app tables without discarding change tracking? Current guidance assigns each migration to one owner.
- How should a product handle unsent edits restored from a backup whose device identity is still active? See [the recovery model](/docs/architecture/device#a-database-that-came-from-elsewhere).

## Limits and failure modes

- How large can an account's directory, a group fan-out and an inbox snapshot become under sustained load? When is an application-specific partition necessary?
- How should a team coordinate recovery of a D1 revision sequence and actor cursors after restoring different backups?
- How should bounded inventory grants be recovered from a permanently lost installation while other devices remain offline?

## SDKs

- Which query shapes need specialized indexes to stay within a widget's time and memory budgets?
- How can a collaborative document compact operation history while accepting a later offline edit from an earlier generation?

See [the compatibility questions](/docs/spec/open) for protocol-specific issues.
