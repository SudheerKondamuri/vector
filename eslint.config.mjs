import { FlatCompat } from "@eslint/eslintrc";
import { defineConfig, globalIgnores } from "eslint/config";

const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

export default defineConfig([
  ...compat.extends("next/core-web-vitals"),
  // TypeScript does not read these scripts, so a misspelled name would only show when that line runs.
  { files: ["**/*.mjs"], rules: { "no-undef": "error" } },
  // The landing page is approved as it is and stays unchanged. A few of its links load the application as a new page, which works.
  { files: ["components/vector/landing/**", "components/vector/hero-demo/**"], rules: { "@next/next/no-html-link-for-pages": "off" } },
  globalIgnores([".next/**", "out/**", "next-env.d.ts", "coverage/**", "playwright-report/**", "test-results/**"]),
]);
