import { resolve } from "node:path";
import process from "node:process";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const repoRoot = resolve(import.meta.dirname, "..");

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, "");
  const serverPort = process.env.SERVER_PORT || env.SERVER_PORT || "3001";

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: [
        {
          find: "@system-design-patterns/core",
          replacement: resolve(repoRoot, "packages/core/src/index.ts"),
        },
        {
          find: /^@system-design-patterns\/([^/]+)\/metadata$/,
          replacement: resolve(repoRoot, "patterns/$1/src/metadata.ts"),
        },
        {
          find: /^@system-design-patterns\/([^/]+)$/,
          replacement: resolve(repoRoot, "patterns/$1/src/index.ts"),
        },
      ],
    },
    build: {
      target: "es2022",
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (
              id.includes("node_modules/react/") ||
              id.includes("node_modules/react-dom/") ||
              id.includes("node_modules/scheduler/")
            ) {
              return "react-vendor";
            }
            if (id.includes("node_modules/@xyflow/") || id.includes("node_modules/d3-")) {
              return "xyflow";
            }
            if (id.includes("/packages/core/src/")) {
              return "core";
            }
            return undefined;
          },
        },
      },
    },
    server: {
      port: 3000,
      proxy: {
        "/api": {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
        },
      },
    },
  };
});
