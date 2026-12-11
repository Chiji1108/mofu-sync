import { defineConfig } from "cf/config";

// Static files only: no Worker script runs. `cf deploy dist` uploads what
// `astro build` wrote.
export default defineConfig({
  worker: {
    name: "mofu-sync-website",
    compatibilityDate: "2026-12-01",
    domains: ["mofusync.dev"],
    assets: { notFoundHandling: "404-page" },
  },
});
