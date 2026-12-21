import { boolean, integer, schema, table, text } from '@mofu-sync/orm/schema'

export default schema({
  todos: table(
    {
      id: text(),
      title: text().min(1).max(200),
      done: boolean().default(false),
      createdAt: integer(),
    },
    { key: 'id', sync: 'list', indexes: { todos_by_time: ['createdAt'] } },
  ),
})
