/** A local development inbox link is public configuration, never an email token. */
export function localInboxUrl(): string | undefined {
  if (process.env.NODE_ENV === "production" || (process.env.VECTOR_CHAIN_ID || "31337") !== "31337") return;
  const value = process.env.VECTOR_LOCAL_EMAIL_UI_URL;
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      && !url.username && !url.password && url.origin === value && url.pathname === "/" && !url.search && !url.hash) return value;
  } catch { /* An invalid optional inbox link is not exposed to browsers. */ }
}
