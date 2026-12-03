import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules",
      "**/dist",
      "**/dist-bff",
      "**/coverage",
      "**/playwright-report",
      "**/test-results",
    ],
  },
  ...tseslint.configs.recommended,
);
