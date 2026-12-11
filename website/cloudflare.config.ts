import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "mofu-sync-website",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    // TanStack Start's server: it answers what was not written out as a file
    entrypoint: "@tanstack/react-start/server-entry",
    domains: ["mofusync.dev"],
  },
});
