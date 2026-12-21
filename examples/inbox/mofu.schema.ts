import { boolean, integer, schema, table, text } from '@mofu-sync/orm/schema'

const group = text()
const summary = {
  messageId: text(),
  author: text(),
  preview: text(),
  sentAt: integer(),
  unread: integer(),
}

export default schema({
  members: table({ group, member: text() }, { key: ['group', 'member'], sync: 'group' }),
  messages: table(
    {
      group,
      id: text(),
      author: text(),
      body: text(),
      sentAt: integer({ default: 0 }),
    },
    { key: ['group', 'id'], sync: { actor: 'group', paged: true } },
  ),
  reads: table({ group, member: text(), through: integer() }, { key: ['group', 'member'], sync: 'group' }),
  summaries: table({ group, member: text(), ...summary }, { key: ['group', 'member'], sync: 'group' }),
  profiles: table({ id: text(), name: text(), image: text({ nullable: true }), suspended: boolean() }, { key: 'id', sync: 'user' }),
  inbox: table(
    { user: text(), groupId: text(), ...summary },
    {
      key: ['user', 'groupId'],
      sync: 'user',
      indexes: { inbox_by_date: ['sentAt', 'groupId'] },
    },
  ),
})
