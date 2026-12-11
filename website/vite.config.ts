import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { fumadocsMdx } from 'fumadocs-mdx/vite';
import { defineConfig } from 'vite';

// The setup TanStack Start documents for Cloudflare Workers:
// https://tanstack.com/start/latest/docs/framework/react/guide/hosting
export default defineConfig({
  plugins: [
    fumadocsMdx(),
    tailwindcss(),
    cloudflare({ viteEnvironment: { name: 'ssr' } }),
    tanstackStart({
      // Pages are written out as HTML at build time and served as files.
      // The Worker answers what is left: search, social images, Markdown.
      prerender: {
        enabled: true,
        crawlLinks: true,
        // /docs/x is written as /docs/x.html, so it is served at the
        // address the links use, without a redirect to /docs/x/
        autoSubfolderIndex: false,
      },
    }),
    react(),
  ],
  resolve: {
    tsconfigPaths: true,
  },
});
