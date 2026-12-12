import { remarkMdxMermaid } from 'fumadocs-core/mdx-plugins';
import { defineConfig } from 'fumadocs-mdx/config';
import { createGenerator, remarkAutoTypeTable } from 'fumadocs-typescript';

// The API reference is read from the declarations in packages/api, with
// that package's own TypeScript settings.
const generator = createGenerator({ tsconfigPath: '../packages/api/tsconfig.json' });

export default defineConfig({
  mdxOptions: {
    remarkPlugins: [
      // ```mermaid blocks become <Mermaid chart="..." />
      remarkMdxMermaid,
      // <auto-type-table path="..." name="..." /> becomes a table of the type's members
      [remarkAutoTypeTable, { generator }],
    ],
  },
});
