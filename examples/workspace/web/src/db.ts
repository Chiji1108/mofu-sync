import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
import * as schema from './schema.ts'
import { me } from './session.ts'

// The app's database, opened as any app opens one. One file is one
// device of one person's: whoever signs in next has a file of their own.
// `?device=b` gives a tab a file of its own, which is how two
// tabs stand for two devices.
const device = new URLSearchParams(location.search).get('device') ?? 'a'
export const client = new SQLocalDrizzle({ databasePath: `workspace-${me}-${device}.sqlite3`, reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

// The app's own migrations, run before anything reads or writes.
await db.run(sql`
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL,
    title TEXT NOT NULL,
    assignee TEXT,
    notes BLOB,
    done INTEGER NOT NULL DEFAULT 0,
    votes INTEGER NOT NULL DEFAULT 0
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL,
    channelId TEXT NOT NULL,
    author TEXT NOT NULL,
    body TEXT NOT NULL
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS reactions (
    messageId TEXT NOT NULL,
    userId TEXT NOT NULL,
    emoji TEXT NOT NULL,
    workspace TEXT NOT NULL,
    PRIMARY KEY (messageId, userId, emoji)
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL,
    messageId TEXT NOT NULL,
    kind TEXT NOT NULL,
    file TEXT NOT NULL,
    poster TEXT
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS members (
    workspace TEXT NOT NULL,
    userId TEXT NOT NULL,
    role TEXT NOT NULL,
    PRIMARY KEY (workspace, userId)
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL,
    name TEXT NOT NULL
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS blocks (
    workspace TEXT NOT NULL,
    blocker TEXT NOT NULL,
    blocked TEXT NOT NULL,
    PRIMARY KEY (workspace, blocker, blocked)
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS my_tasks (
    person TEXT NOT NULL,
    workspace TEXT NOT NULL,
    taskId TEXT NOT NULL,
    title TEXT NOT NULL,
    done INTEGER NOT NULL,
    PRIMARY KEY (workspace, taskId)
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS reads (
    channelId TEXT NOT NULL,
    userId TEXT NOT NULL,
    workspace TEXT NOT NULL,
    readTo INTEGER NOT NULL,
    PRIMARY KEY (channelId, userId)
  )`)
await db.run(sql`
  CREATE TABLE IF NOT EXISTS unsaved (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL,
    channelId TEXT,
    body TEXT NOT NULL,
    reason TEXT NOT NULL
  )`)
