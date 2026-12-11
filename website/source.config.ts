import { remarkMdxMermaid } from 'fumadocs-core/mdx-plugins';
import { defineConfig } from 'fumadocs-mdx/config';

export default defineConfig({
  mdxOptions: {
    // ```mermaid blocks become <Mermaid chart="..." />
    remarkPlugins: [remarkMdxMermaid],
  },
});
