/** Parses "12.34" into 1234. */
export function parse(text) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) throw new TypeError(`Not an amount: ${text}`);
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -cents : cents;
}

/** Formats 1234 as "12.34". */
export function format(cents) {
  const digits = String(Math.abs(cents)).padStart(3, "0");
  return `${cents < 0 ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** `basisPoints` hundredths of a percent of an amount. */
export function share(cents, basisPoints) {
  return Math.floor((cents * basisPoints) / 10_000);
}
