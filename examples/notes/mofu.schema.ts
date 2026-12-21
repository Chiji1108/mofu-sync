import { boolean, bytes, counter, integer, local, map, real, schema, set, table, text } from '@mofu-sync/orm/schema'

export default schema({
  notes: table(
    {
      id: text(),
      title: text(),
      starred: boolean({ default: false }),
      views: counter(),
      tags: set(),
      attributes: map(),
      preview: bytes({ nullable: true }),
      rating: real({ nullable: true }),
      draft: local(text({ nullable: true })),
    },
    { key: 'id', sync: 'notebook', indexes: { notes_by_title: ['title'] } },
  ),
  comments: table(
    {
      id: text(),
      note: text(),
      body: text(),
    },
    { key: 'id', sync: { actor: 'notebook', partitionBy: 'note', paged: true } },
  ),
  reactions: table(
    {
      comment: text(),
      author: text(),
      emoji: text(),
    },
    { key: ['comment', 'author'], sync: { actor: 'notebook', parent: { table: 'comments', by: ['comment'] } } },
  ),
  preferences: table(
    {
      id: integer(),
      value: text(),
    },
    { key: 'id' },
  ),
})
