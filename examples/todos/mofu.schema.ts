import { boolean, integer, schema, table, text } from '@mofu-sync/orm/schema'

// Each device originally allocated integers starting at 1. Migrate those
// keys and their references together before assigning rows to an account.
export default schema({
  lists: table(
    {
      id: text(),
      name: text(),
    },
    { key: 'id', sync: 'person' },
  ),
  todos: table(
    {
      id: text(),
      listId: text(),
      title: text(),
      done: boolean().default(false).resolve('any'),
      createdAt: integer(),
    },
    { key: 'id', sync: 'person', indexes: { todos_by_list: ['listId'] } },
  ),
})
