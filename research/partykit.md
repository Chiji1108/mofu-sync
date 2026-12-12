# PartyKit

Read: partykit.io; docs.partykit.io (the PartyServer API, hibernation,
y-partykit, partysocket); the READMEs of cloudflare/partykit, partyserver
and y-partyserver. Read for presence and broadcast, and for Yjs on
Durable Objects, not for sync: the usual headings do not fit, so this
note has its own.

## What it is

- Rooms on Durable Objects: sockets, hooks for connect, message, close
  and alarm, a broadcast to every connection but those named.
- Joined Cloudflare in 2024. The hosted platform was announced as
  shutting down in October 2026; the library `partyserver` on Workers is
  what remains, with `partysocket`, `y-partyserver`, `partysub` and an
  experimental `partysync` beside it.

## Sockets

- Each connection can hold a small state, up to 2KB; more throws. Whether
  it survives the object sleeping is not said on the pages read.
- Up to 32,000 connections a room with hibernation, 100 without; a room
  has about 128MB of memory.
- With hibernation the object is unloaded between messages and made
  again on the next. Fields in memory and handlers attached by hand are
  lost.
- Connections can carry tags, and a broadcast can be sent to those with
  a tag.
- A hook runs before a connection is made, in the Worker and not in the
  room, and can refuse it.

## Yjs

- The document is kept in the object's memory once loaded, until the
  last connection ends. y-partykit says it does not support hibernation.
- Stored either as one snapshot or as a history of updates, cut at 10MB
  and then made a snapshot.
- Saved after edits stop for 2 seconds, and at least every 10.
- Awareness is carried by the provider; how the server relays it is not
  said.

## The client socket

- Reconnects by itself: a first wait of 1 to 5 seconds at random, growing
  by 1.3, up to 10 seconds.
- Messages sent while disconnected are kept and sent on opening, without
  limit by default.

## What Mofu leaves out or does otherwise

- A document is in a column and merged on each write, not held in
  memory: the actor can sleep. The price is reading the whole document
  for each save.
- What is passed on is not kept while disconnected: it would arrive late
  as something that is no longer so. Row changes come from the log.
- No layer between Mofu and Durable Objects: Mofu needs sockets, an
  alarm and SQLite of them, and those are few calls.

## Taken and not taken

- Taken: 2KB as the size of a presence; the hook before connecting is
  the shape of Mofu's Worker settling who is asking; 2 and 10 seconds
  for saving a document; the socket's waits as first values for a
  client; tags as the way to send only to some sockets, should that be
  wanted.
- Not taken: `partyserver` as a base; `partysub` (one room on several
  objects; in Mofu the app divides its actors); `partysync` (state from
  an object to a client, with no writing offline).
