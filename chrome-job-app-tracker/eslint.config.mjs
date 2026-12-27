import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/.wrangler/**"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["packages/server/src/**/*.ts", "packages/shared/src/**/*.ts"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["packages/extension/src/**/*.ts"],
    languageOptions: { globals: { ...globals.browser, ...globals.webextensions } },
  },
  {
    files: ["packages/extension/scripts/**/*.mjs"],
    languageOptions: { globals: { ...globals.node, Bun: "readonly" } },
  },
  {
    files: ["packages/extension/e2e/**/*.ts", "packages/extension/playwright.config.ts"],
    languageOptions: { globals: globals.node },
  },
);
