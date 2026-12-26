import { FlatCompat } from "@eslint/eslintrc";
import { defineConfig, globalIgnores } from "eslint/config";

const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

export default defineConfig([
  ...compat.extends("next/core-web-vitals"),
  // TypeScript does not read these scripts, so a misspelled name would only show when that line runs.
  { files: ["**/*.mjs"], rules: { "no-undef": "error" } },
  globalIgnores([".next/**", "out/**", "next-env.d.ts", "coverage/**", "playwright-report/**", "test-results/**"]),
]);
