/** The keys with which agents work for an account. */
import type { ApiCredentialRecord } from "./types";
import { day } from "./words.ts";

type Key = Pick<ApiCredentialRecord, "createdAt" | "expiresAt" | "revokedAt" | "lastUsedAt">;
const at = (iso: string | null | undefined) => iso ? Date.parse(iso) : 0;

/** The keys that work now, the newest first. */
export const working = <Item extends Key>(keys: Item[], now: number): Item[] => keys.filter(key => !key.revokedAt && at(key.expiresAt) > now).sort((a, b) => at(b.createdAt) - at(a.createdAt));
/** The one that was used last. Null when none was. */
export const latest = <Item extends Key>(keys: Item[]): Item | null => keys.reduce<Item | null>((found, key) => at(key.lastUsedAt) > at(found?.lastUsedAt) ? key : found, null);
/** When it was used: "today at 14:32", "on 3 May". Keys from before Vector kept this may have been used too, so nothing says "never". */
export function usedWhen(key: Key, now: number): string | null {
  if (!key.lastUsedAt) return null;
  const when = day(key.lastUsedAt, now);
  return / at \d/.test(when) ? when : `on ${when}`;
}
