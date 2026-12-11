---
title: Cost
---

Mofu is built to be cheap to run before it is built to be fast to sync. The
person at the screen is served by the device's own SQLite, so whether a
change reaches the server in 50 ms or in half a second is not felt. What the
server writes and keeps is paid for by whoever runs the app, every month,
for every user. So where the two pull apart, Mofu gives up speed of sync
for fewer rows written, less kept, and less time awake.

What that decides:

- **Few rows written for each change.** One packed record of Mofu's beside
  the app's row ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)), not one per column.
- **Changes sent together.** A device gathers what the app wrote over a
  short moment into one batch, so many edits wake the sync actor once and
  write one record of the batch. How long it gathers is the app's to set; a
  chat wants it short.
- **Asleep whenever nothing is said.** Sockets hibernate, and keepalives
  are answered without waking the sync actor.
- **Nothing kept that grows with edits.** State, not a log; deletes and
  kept answers are forgotten after the period ([Conflict resolution](/docs/architecture/conflicts)).
- **Not everything sent to everyone.** A paged table sends a page, not the
  table ([Partial sync](/docs/architecture/partial-sync)).

What is not given up: the speed of the app's own writes on the device, and
that every device ends in the same state.

These are claims until measured. The numbers Mofu will publish, and the
ones a change to Mofu is judged by:

| Measure | What is counted |
| --- | --- |
| rows written per change | the server's rows written for one change of the app's, and for one batch |
| room per row | Mofu's bytes kept beside the app's, on the server and on the device |
| bytes per change | what crosses the wire for one changed value |
| cost of a million changes | at Cloudflare's prices, with what makes it up |
| cost of a write on the device | the app's write with Mofu's triggers against without |
| time to agree | from one device's write to another device holding it |
