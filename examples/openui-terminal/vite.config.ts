import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { fileURLToPath } from "node:url";

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [svelte()],
  resolve: {
    alias: {
      "@rtkit/terminal-kit/chart": source("../../packages/terminal-kit/src/lib/chart.ts"),
      "@rtkit/terminal-kit": source("../../packages/terminal-kit/src/lib/index.ts"),
    },
  },
  server: {
    port: 5192,
    strictPort: true,
    proxy: {
      "/api": "http://localhost:8792",
    },
  },
});
