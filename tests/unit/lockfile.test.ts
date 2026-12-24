import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("names the registry and a checksum for every locked package, so that npm refuses anything else", () => {
  const { packages } = JSON.parse(readFileSync("package-lock.json", "utf8")) as { packages: Record<string, { resolved?: string; integrity?: string }> };
  const unchecked = Object.entries(packages).filter(([path, entry]) => path
    && !(entry.integrity?.startsWith("sha512-") && entry.resolved?.startsWith("https://registry.npmjs.org/")));
  expect(unchecked.map(([path]) => path)).toEqual([]);
});
