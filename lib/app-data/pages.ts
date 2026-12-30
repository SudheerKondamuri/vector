/** Which page an address shows, and to whom. The server still decides what somebody may read: this only spares people a page full of refusals. */
import { STAGE_KEYS, type StageKey } from "./course.ts";
import type { AccessTerms, PilotUser } from "./types";

export type Page = "entry" | "onboarding" | "workspace" | "explore" | "agreement" | "draft" | "money" | "developers" | "account" | "administration";
export type Place = { page: Page } | { to: string } | { state: "waiting" | "away" | "missing" };
export interface Session { user: Pick<PilotUser, "emailVerified" | "isAdmin"> | null; access: AccessTerms | null; loading: boolean; away: boolean; /** They signed out themselves. */ left: boolean; /** The part of the page that the address names, with its "#". */ hash?: string }

const FIXED: Record<string, Page> = { workspace: "workspace", explore: "explore", settlements: "money", developers: "developers", activity: "workspace" };
export function pageOf(path: string): Page | null {
  const [first, second, third, ...more] = path.split("/").filter(Boolean);
  if (more.length) return null;
  if (first === "auth") return !third && (!second || ["sign-in", "register", "verify", "recover", "reset"].includes(second)) ? "entry" : null;
  if (first === "onboarding") return !third && (!second || ["give", "take", "agent", "review"].includes(second)) ? "onboarding" : null;
  if (first === "agreements") return second === "new" ? third ? null : "draft" : second && (!third || STAGE_KEYS.includes(third as StageKey)) ? "agreement" : null;
  if (first === "settings") return third ? null : !second ? "account" : second === "administration" ? "administration" : null;
  return !second && first && Object.hasOwn(FIXED, first) ? FIXED[first] : null;
}

/** An address of this application to go to after signing in, or nothing. */
export function nextOf(next: string | null): string | null {
  if (!next || !/^\/[^/\\]/.test(next) || next.includes("\\")) return null;
  const path = next.split(/[?#]/)[0];
  // URL parsing normalizes dot segments and control characters before navigation.
  if (/[\t\r\n]/.test(next) || new URL(next, "https://local.invalid").pathname !== path) return null;
  const page = pageOf(path);
  return page && page !== "entry" ? next : null;
}

const readable = (page: Page) => page === "explore" || page === "developers" || page === "agreement";
export function placeFor(path: string, query: URLSearchParams, { user, access, loading, away, left, hash = "" }: Session): Place {
  const old = oldAddress(path, query, hash);
  if (old) return { to: old };
  if (path === "/agreements") return { to: "/workspace" };
  const page = pageOf(path);
  if (!page) return { state: "missing" };
  if (loading) return { state: "waiting" };
  if (away && !user) return { state: "away" };
  if (page === "entry") return { page };
  const search = query.toString(), here = path + (search ? `?${search}` : "") + hash;
  if (!user) return access?.browsing && readable(page) ? { page } : { to: `/auth/sign-in${left || here === "/workspace" ? "" : `?next=${encodeURIComponent(here)}`}` };
  if (page === "administration" && !user.isAdmin) return { state: "missing" };
  return user.emailVerified === false ? { to: `/auth/verify${["/workspace", "/onboarding"].includes(here) ? "" : `?next=${encodeURIComponent(here)}`}` } : { page };
}

const TABS: Record<string, StageKey> = { task: "terms", proposals: "work", evidence: "checks", review: "decision", settlement: "payout" };
/** Where an address of the earlier interface leads now. Emails, bookmarks and other pages still use them. */
export function oldAddress(path: string, query: URLSearchParams, hash = ""): string | null {
  const id = query.get("task") ?? query.get("appointment"), view = query.get("view"), token = (name: string) => query.get(name) ? `token=${encodeURIComponent(query.get(name)!)}` : null;
  const step = view === "compose" && query.get("step") === "reviewers" ? "?step=reviewers" : "";
  const agreement = id && ![".", ".."].includes(id) ? `/agreements/${encodeURIComponent(id)}` : null;
  if (path === "/explore") return agreement ?? null;
  if (path !== "/workspace" || ![...query.keys()].length) return null;
  if (query.get("verify")) return `/auth/verify?${token("verify")}`;
  if (query.get("reset")) return `/auth/reset?${token("reset")}`;
  if (query.get("invite")) return `/auth/register?${token("invite")}${agreement ? `&next=${encodeURIComponent(agreement)}` : ""}`;
  if (agreement && step) return agreement + step;
  if (agreement) { const tab = query.get("tab"); return tab && Object.hasOwn(TABS, tab) ? `${agreement}/${TABS[tab]}` : agreement; }
  if (query.get("create") === "1" || view === "compose") return "/agreements/new" + step;
  // The landing page has a link to the keys of an account, which were a part of its settings once.
  if (view === "profile" || view === "settings") return hash === "#credentials" ? "/developers#keys" : "/settings";
  if (view === "administration") return "/settings/administration";
  if (view === "accepted") return "/settlements";
  if (view === "guide") return "/onboarding";
  if (view === "notifications") return "/activity";
  return view === "tasks" ? "/workspace" : null;
}
