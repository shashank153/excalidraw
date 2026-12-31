import path from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import svgr from "vite-plugin-svgr";

const server = process.env.SERVER_URL || "http://127.0.0.1:3101";

export default defineConfig({
  root: __dirname,
  css: {
    preprocessorOptions: { scss: { api: "modern-compiler" } },
  },
  resolve: {
    // use the editor's sources, see "excalidraw-source" in its `exports`
    conditions: ["excalidraw-source"],
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.APP_PORT || 3100),
    strictPort: true,
    fs: { allow: [path.resolve(__dirname, "../..")] },
    proxy: {
      "/api": server,
      "/mcp": server,
      "/socket": { target: server, ws: true },
    },
  },
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 6000,
    // fonts have to be files, as they're also loaded by path
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.name?.endsWith(".woff2")
            ? `fonts/${asset.name.split("-")[0]}/[name][extname]`
            : "assets/[name]-[hash][extname]",
      },
    },
  },
  plugins: [react(), svgr()],
});
