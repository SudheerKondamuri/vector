import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

/** Collects what goes wrong in a page while a journey uses it: uncaught errors, anything the content policy blocks, and a component that reloads itself without end. */
export function watchPage(page, errors) {
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (/Content Security Policy/i.test(message.text())) errors.push(`${new URL(page.url()).pathname}: ${message.text()}`); });
  const asked = new Map();
  page.on("request", request => {
    if (!["fetch", "xhr"].includes(request.resourceType())) return;
    const { pathname, search } = new URL(request.url());
    const what = `${request.method()} ${pathname}${search}`;
    const now = performance.now();
    const recent = [...(asked.get(what) ?? []).filter(at => now - at < 10_000), now];
    asked.set(what, recent);
    if (recent.length === 25) errors.push(`${new URL(page.url()).pathname} sent ${request.method()} ${pathname} 25 times within 10 seconds`);
  });
}

export const privateFields = page => [page.locator(".secret-line, input[type=password], input[name=invite], input#invite, input#entry-invite")];

let checker;
/**
 * A picture of a page that fits its window and that a program finds nothing wrong with for people who use a keyboard or a screen reader
 * (WCAG 2.2, levels A and AA). A program finds only a part of what can be wrong.
 */
export async function picture(page, path, fullPage = true) {
  const name = path.slice(path.lastIndexOf("/") + 1, -".png".length);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} overflows`);
  checker ??= await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  if (!await page.evaluate(() => "axe" in window)) await page.evaluate(checker);
  // As the page is when nothing moves any more, and from its top, so that no fixed bar covers what is measured.
  await page.evaluate(full => { for (const animation of document.getAnimations()) try { animation.finish(); } catch { /* It has no end. */ } if (full) scrollTo({ top: 0, left: 0, behavior: "instant" }); }, fullPage);
  const barriers = await page.evaluate(async () => (await window.axe.run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } }))
    .violations.flatMap(rule => rule.nodes.map(node => `${rule.id} at ${node.target.join(" ")}: ${node.failureSummary}`)));
  // Invitation links and one-time keys must never become part of the evidence pack.
  await page.screenshot({ path, fullPage, animations: "disabled", mask: privateFields(page) });
  assert.deepEqual(barriers, [], `${name} has barriers`);
}
