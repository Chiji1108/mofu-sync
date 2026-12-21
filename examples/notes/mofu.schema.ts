import { boolean, bytes, counter, integer, map, real, schema, set, table, text } from '@mofu-sync/orm/schema'

export default schema({
  notes: table(
    {
      id: text(),
      title: text().max(200),
      starred: boolean().default(false),
      views: counter(),
      tags: set(),
      attributes: map(),
      preview: bytes({ nullable: true }),
      rating: real().min(0).max(5).nullable(),
      draft: text().max(2000).nullable().local(),
    },
    {
      key: 'id',
      sync: 'notebook',
      indexes: { notes_by_title: ['title'] },
      search: { columns: ['title', 'draft'], tokenizer: 'trigram' },
    },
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
      value: text().min(1).max(50),
    },
    { key: 'id' },
  ),
})
