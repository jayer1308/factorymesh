import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The BFF build output must never be picked up as test files.
    exclude: ["**/node_modules/**", "**/dist/**", "**/dist-bff/**"],
  },
});
