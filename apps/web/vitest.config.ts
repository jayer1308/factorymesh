import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The unit job runs `vitest run` with no prior build, and
    // @factorymesh/contracts resolves to its built output (dist/index.js).
    // Resolve it to the TypeScript source in tests instead, so the suite
    // passes on a fresh checkout without `pnpm build` (CI lesson, M1).
    // The same holds for @factorymesh/api-client and @factorymesh/ui:
    // the PWA code imports them, and their dist/ does not exist when
    // the unit job runs (M2 CI lesson — same class of bug as M1).
    alias: {
      "@factorymesh/contracts": fileURLToPath(
        new URL("../../packages/contracts/src/index.ts", import.meta.url),
      ),
      "@factorymesh/api-client": fileURLToPath(
        new URL("../../packages/api-client/src/index.ts", import.meta.url),
      ),
      "@factorymesh/ui": fileURLToPath(
        new URL("../../packages/ui/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    // The BFF build output must never be picked up as test files.
    exclude: ["**/node_modules/**", "**/dist/**", "**/dist-bff/**"],
  },
});
