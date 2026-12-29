import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repository = fileURLToPath(new URL("..", import.meta.url));

/** Local only. It borrows the landing page, the types and the fonts of the application and changes none of them. */
const config = {
  root: here,
  resolve: { alias: [{ find: "next/link", replacement: `${here}shims/next-link.tsx` }, { find: /^@\//, replacement: repository }] },
  oxc: { jsx: { runtime: "automatic" } },
  server: { host: "127.0.0.1", port: 43800, fs: { allow: [repository, realpathSync(`${repository}node_modules`)] } },
  preview: { host: "127.0.0.1", port: 43800 },
  build: { chunkSizeWarningLimit: 1200 },
};

export default config;
