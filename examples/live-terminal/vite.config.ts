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
      "@rtkit/subscriptions": source("../../packages/rt-subscriptions/src/index.ts"),
    },
  },
  server: {
    port: 5191,
    strictPort: true,
    proxy: {
      "/rt": "http://localhost:8791",
      "/api": "http://localhost:8791",
    },
  },
});
