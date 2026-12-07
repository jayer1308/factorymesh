import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The unit job runs `vitest run` with no prior build, and
// @factorymesh/contracts resolves to its built output (dist/index.js).
// Resolve it to the TypeScript source in tests instead, so the suite
// passes on a fresh checkout without `pnpm build` (CI lesson, M1).
export default defineConfig({
  resolve: {
    alias: {
      "@factorymesh/contracts": fileURLToPath(
        new URL("../../packages/contracts/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
});
