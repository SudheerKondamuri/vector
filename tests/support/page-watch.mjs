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

export const privateFields = page => [page.locator(".secret-line, input[type=password], input[name=invite]")];

let checker;
/**
 * A picture of a page that fits its window and that a program finds nothing wrong with for people who use a keyboard or a screen reader
 * (WCAG 2.2, levels A and AA). A program finds only a part of what can be wrong.
 */
export async function picture(page, path, fullPage = true) {
  const name = path.slice(path.lastIndexOf("/") + 1, -".png".length);
  // A viewport resize is followed by ResizeObserver and a render of the agreement map.
  // Measure the same layout the screenshot will show, after both have had a frame.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  checker ??= await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  if (!await page.evaluate(() => "axe" in window)) await page.evaluate(checker);
  // As the page is when nothing moves any more, and from its top, so that no fixed bar covers what is measured.
  await page.evaluate(full => { for (const animation of document.getAnimations()) try { animation.finish(); } catch { /* It has no end. */ } if (full) scrollTo({ top: 0, left: 0, behavior: "instant" }); }, fullPage);
  const width = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth }));
  // The innermost elements that reach over the edge, so that a failure names its cause.
  const wide = width.page <= width.viewport ? [] : await page.evaluate(() => [...document.querySelectorAll("body *")].filter(item => item.getBoundingClientRect().right > innerWidth + 1 && ![...item.children].some(child => child.getBoundingClientRect().right > innerWidth + 1)).slice(0, 6)
    .map(item => `${item.tagName.toLowerCase()}.${item.getAttribute("class")} in .${item.parentElement.getAttribute("class")} to ${Math.round(item.getBoundingClientRect().right)}px`));
  assert.ok(width.page <= width.viewport, `${name} overflows (${width.page}px in ${width.viewport}px): ${wide.join(", ")}`);
  const barriers = await page.evaluate(async () => (await window.axe.run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } }))
    .violations.flatMap(rule => rule.nodes.map(node => `${rule.id} at ${node.target.join(" ")}: ${node.failureSummary}`)));
  // Invitation links and one-time keys must never become part of the evidence pack.
  await page.screenshot({ path, fullPage, animations: "disabled", mask: privateFields(page) });
  assert.deepEqual(barriers, [], `${name} has barriers`);
}
