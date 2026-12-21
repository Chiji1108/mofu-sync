import { schema, table, text } from '@mofu-sync/orm/schema'
import { escrow } from '@mofu-sync/escrow'
import { richText } from '@mofu-sync/rich-text'
import { orderedList } from '@mofu-sync/ordered-list'
import { point } from '@mofu-sync/spatial'
import { color } from '@example/color'

export default schema({
  pages: table(
    {
      id: text(),
      title: text(),
      body: richText(),
      checklist: orderedList(),
      location: point({ nullable: true }),
      accent: color({ nullable: true }),
    },
    { key: 'id', sync: 'space' },
  ),
  stock: table(
    {
      id: text(),
      quantity: escrow(),
    },
    { key: 'id', sync: 'space' },
  ),
})
