import { remarkMdxMermaid } from 'fumadocs-core/mdx-plugins'
import { defineConfig } from 'fumadocs-mdx/config'
import { createGenerator, remarkAutoTypeTable } from 'fumadocs-typescript'

// Read type tables from the same SDK declarations that ship with the examples.
const generator = createGenerator({ tsconfigPath: '../packages/orm/tsconfig.json' })

export default defineConfig({
  mdxOptions: {
    remarkPlugins: [
      // ```mermaid blocks become <Mermaid chart="..." />
      remarkMdxMermaid,
      // <auto-type-table path="..." name="..." /> becomes a table of the type's members
      [remarkAutoTypeTable, { generator }],
    ],
  },
})
