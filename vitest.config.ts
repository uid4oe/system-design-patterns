import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const root = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@system-design-patterns/core/node",
        replacement: resolve(root, "packages/core/src/node-eval.ts"),
      },
      {
        find: "@system-design-patterns/core",
        replacement: resolve(root, "packages/core/src/index.ts"),
      },
      {
        find: /^@system-design-patterns\/([^/]+)\/metadata$/,
        replacement: resolve(root, "patterns/$1/src/metadata.ts"),
      },
      {
        find: /^@system-design-patterns\/([^/]+)$/,
        replacement: resolve(root, "patterns/$1/src/index.ts"),
      },
    ],
  },
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "server/src/**/*.test.ts",
      "frontend/src/**/*.test.{ts,tsx}",
      "patterns/*/src/**/*.test.ts",
    ],
  },
});
