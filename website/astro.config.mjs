// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import mermaid from "astro-mermaid";
import starlightThemeNova from "starlight-theme-nova";

export default defineConfig({
  site: "https://mofusync.dev",
  integrations: [
    // Before Starlight, so the diagrams are picked out of the Markdown first.
    mermaid({ autoTheme: true }),
    starlight({
      plugins: [
        starlightThemeNova({
          nav: [
            { label: "Design", href: "/design/" },
            { label: "Protocol", href: "/protocol/" },
          ],
        }),
      ],
      title: "Mofu Sync",
      logo: {
        light: "./src/assets/logo-light.svg",
        dark: "./src/assets/logo-dark.svg",
      },
      favicon: "/favicon.svg",
      description:
        "Mofu Sync adds sync to the SQLite database your app already has. Keep your tables, your ORM and your queries.",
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
