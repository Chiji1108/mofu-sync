import { attachment, boolean, bytes, counter, integer, map, schema, set, table, text } from '@mofu-sync/orm/schema'

export default schema({
  members: table({ user_id: text(), role: text() }, { key: 'user_id', sync: 'app' }),
  tasks: table(
    {
      id: text(),
      title: text(),
      due_at: integer({ nullable: true }),
      labels: text({ default: '[]' }),
      done: boolean({ default: false }),
      votes: counter(),
      notes: bytes({ nullable: true, format: 'yjs' }),
      size: text({ default: 'small' }),
      tags: set(),
      fields: map(),
    },
    { key: 'id', sync: 'app' },
  ),
  log: table({ id: text(), line: text() }, { key: 'id', sync: 'app' }),
  files: table({ id: text(), file: attachment() }, { key: 'id', sync: 'room' }),
  users: table({ userId: text() }, { key: 'userId', sync: 'workspace' }),
  jobs: table(
    { id: text(), title: text(), done: boolean({ default: false }), assignee: text({ nullable: true }) },
    { key: 'id', sync: 'workspace' },
  ),
  messages: table({ id: text(), channel: text(), author: text(), body: text() }, { key: 'id', sync: 'workspace' }),
  talks: table(
    { channel: text(), userId: text(), last: text(), unread: integer() },
    { key: ['channel', 'userId'], sync: 'workspace' },
  ),
  my_tasks: table(
    { workspace: text(), task_id: text(), title: text(), done: boolean() },
    { key: ['workspace', 'task_id'], sync: 'person' },
  ),
  my_talks: table(
    { workspace: text(), channel: text(), last: text(), unread: integer() },
    { key: ['workspace', 'channel'], sync: 'person' },
  ),
})
