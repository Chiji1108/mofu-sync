import { boolean, integer, schema, table, text } from '@mofu-sync/orm/schema'
const sync = 'workspace'
const following = { actor: sync, parent: { table: 'messages', by: ['messageId'] as 'messageId'[] } }
const entry = { messageId: text(), userId: text(), emoji: text() }
const message = { id: text(), messageId: text(), text: text() }
const detail = { tags: text({ nullable: true }), day: integer({ nullable: true }) }

export default schema({
  members: table({ userId: text() }, { sync, key: 'userId' }),
  messages: table(
    { id: text(), channel: text(), author: text(), body: text() },
    { key: 'id', sync: { actor: sync, partitionBy: 'channel', paged: true } },
  ),
  reactions: table(entry, { sync: following, key: ['messageId', 'userId', 'emoji'] }),
  reads: table({ channel: text(), userId: text(), readTo: integer() }, { sync, key: ['channel', 'userId'] }),
  tasks: table(
    { id: text(), list: text(), done: boolean({ default: false }) },
    { sync, key: 'id', indexes: { tasks_list: ['list'] } },
  ),
  scores: table({ userId: text(), game: text(), points: integer() }, { sync, key: 'userId' }),
  laps: table({ id: text(), track: text(), ms: integer(), at: integer({ nullable: true }), ...detail }, { sync, key: 'id' }),
  reaction_counts: table({ messageId: text(), emoji: text(), count: integer() }, { sync: following, key: ['messageId', 'emoji'] }),
  progress: table({ list: text(), done: integer(), total: integer() }, { sync, key: 'list' }),
  sizes: table({ channel: text(), messages: integer() }, { sync, key: 'channel' }),
  talks: table({ channel: text(), userId: text(), last: text(), unread: integer() }, { sync, key: ['channel', 'userId'] }),
  latest: table({ channel: text(), body: text(), author: text(), at: integer() }, { sync, key: 'channel' }),
  top: table({ game: text(), leader: text(), points: integer(), players: integer(), strong: integer() }, { sync, key: 'game' }),
  high: table({ game: text(), n: integer(), rows: integer() }, { sync, key: 'game' }),
  fastest: table({ track: text(), place: text(), n: integer() }, { sync, key: 'track' }),
  records: table(
    { track: text(), holder: text(), at: integer(), seen: integer({ nullable: true }), ...detail },
    { sync, key: 'track' },
  ),
  recent: table({ channel: text(), id: text(), body: text(), author: text(), at: integer() }, { sync, key: ['channel', 'id'] }),
  podium: table({ track: text(), lap: text(), ms: integer() }, { sync, key: ['track', 'lap'] }),
  notes: table(message, { sync: following, key: 'id' }),
  last_notes: table({ messageId: text(), id: text(), text: text() }, { sync: following, key: ['messageId', 'id'] }),
  last_reactions: table(entry, { sync: following, key: ['messageId', 'userId', 'emoji'] }),
  papers: table(message, { sync: following, key: 'id' }),
  digests: table({ messageId: text(), text: text() }, { sync: following, key: 'messageId' }),
  shouts: table({ channel: text(), text: text() }, { sync, key: 'channel' }),
  digest_marks: table({ messageId: text(), digests: integer() }, { sync: following, key: 'messageId' }),
  my_talks: table(
    { workspace: text(), channel: text(), last: text(), unread: integer() },
    { key: ['workspace', 'channel'], sync: 'person' },
  ),
  items: table({ id: text(), kind: text() }, { sync: 'person', key: 'id' }),
  item_counts: table({ kind: text(), count: integer() }, { sync: 'person', key: 'kind' }),
})
