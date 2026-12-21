import { boolean, integer, schema, table, text } from '@mofu-sync/orm/schema'
import { richText } from '@mofu-sync/rich-text'
import { point } from '@mofu-sync/spatial'

export default schema({
  todos: table({
    id: text(),
    title: text().min(1).max(200),
    done: boolean().default(false),
    createdAt: integer(),
    body: richText(),
    location: point({ nullable: true }),
  }, { key: 'id', indexes: { todos_by_time: ['createdAt'] } }),
})
