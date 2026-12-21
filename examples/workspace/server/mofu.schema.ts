import { attachment, boolean, counter, integer, schema, table, text } from '@mofu-sync/orm/schema'
import { richText } from '@mofu-sync/rich-text'

const sync = 'workspace'
const workspace = text()
const child = { actor: sync, parent: { table: 'messages', by: ['messageId'] as 'messageId'[] } }

export default schema({
  members: table({ workspace, userId: text(), role: text() }, { key: ['workspace', 'userId'], sync }),
  channels: table({ workspace, id: text(), name: text() }, { key: 'id', sync }),
  tasks: table(
    {
      workspace,
      id: text(),
      title: text(),
      assignee: text().nullable().resolve('rejectConflict'),
      notes: richText(),
      done: boolean().default(false).resolve('any'),
      votes: counter(),
    },
    { key: 'id', sync, indexes: { assigned_tasks: ['assignee'] } },
  ),
  messages: table(
    { workspace, id: text(), channelId: text(), author: text(), body: text() },
    {
      key: 'id',
      sync: { actor: sync, partitionBy: 'channelId', paged: true },
      indexes: { messages_by_channel: ['channelId'] },
    },
  ),
  reactions: table(
    { workspace, messageId: text(), userId: text(), emoji: text() },
    {
      key: ['messageId', 'userId', 'emoji'],
      sync: child,
    },
  ),
  files: table(
    { workspace, id: text(), messageId: text(), kind: text(), file: attachment(), poster: attachment({ nullable: true }) },
    {
      key: 'id',
      sync: child,
      indexes: { files_by_message: ['messageId'] },
    },
  ),
  blocks: table({ workspace, blocker: text(), blocked: text() }, { key: ['workspace', 'blocker', 'blocked'], sync }),
  reads: table({ workspace, channelId: text(), userId: text(), readTo: integer().resolve('max') }, { key: ['channelId', 'userId'], sync }),
  unreads: table({ workspace, channelId: text(), userId: text(), unread: integer() }, { key: ['channelId', 'userId'], sync }),
  profiles: table(
    {
      person: text(),
      id: text(),
      name: text(),
      image: text({ nullable: true }),
      suspended: boolean(),
    },
    { sync: 'person', key: 'id' },
  ),
  my_tasks: table(
    { person: text(), workspace, taskId: text(), title: text(), done: boolean() },
    {
      key: ['workspace', 'taskId'],
      sync: 'person',
    },
  ),
  // A local table for rejected messages. No actor gets these drafts.
  unsaved: table({ id: text(), workspace, channelId: text({ nullable: true }), body: text(), reason: text() }, { key: 'id' }),
})
