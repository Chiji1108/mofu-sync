// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import mermaid from "astro-mermaid";

export default defineConfig({
  site: "https://mofusync.dev",
  integrations: [
    // Before Starlight, so the diagrams are picked out of the Markdown first.
    mermaid({ autoTheme: true }),
    starlight({
      title: "Mofu Sync",
      description:
        "Sync for apps that keep their data in SQLite, with sync actors on Cloudflare Durable Objects.",
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/Chiji1108/mofu-sync",
        },
      ],
      editLink: {
        baseUrl: "https://github.com/Chiji1108/mofu-sync/edit/main/website/",
      },
      sidebar: [
        { label: "Design", items: [{ autogenerate: { directory: "design" } }] },
        { label: "Protocol", items: [{ autogenerate: { directory: "protocol" } }] },
      ],
    }),
  ],
});
