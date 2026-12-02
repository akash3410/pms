import path from "node:path"
import { fileURLToPath } from "node:url"

import { defineConfig } from "vitest/config"

const rootDir = path.dirname(fileURLToPath(import.meta.url))

/**
 * Unit-test runner for the frontend.
 *
 * Kept separate from `vite.config.ts` so tests do not load the Tailwind plugin
 * and the dev-server proxy. Component tests run in jsdom with the shared
 * Testing Library setup and the same `@/` alias the app uses.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./src"),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    restoreMocks: true,
  },
})
