/** Collects what goes wrong in a page while a journey uses it: uncaught errors, and a component that reloads itself without end. */
export function watchPage(page, errors) {
  page.on("pageerror", error => errors.push(error.message));
  const asked = new Map();
  page.on("request", request => {
    if (!["fetch", "xhr"].includes(request.resourceType())) return;
    const { pathname, search } = new URL(request.url());
    const what = `${request.method()} ${pathname}${search}`;
    const now = performance.now();
    const recent = [...(asked.get(what) ?? []).filter(at => now - at < 10_000), now];
    asked.set(what, recent);
    if (recent.length === 25) errors.push(`${new URL(page.url()).pathname}${new URL(page.url()).search} sent ${what} 25 times within 10 seconds`);
  });
}
