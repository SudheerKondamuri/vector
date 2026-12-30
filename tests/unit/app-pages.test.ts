import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { nextOf, oldAddress, pageOf, placeFor, type Session } from "../../lib/app-data/pages";

const signedIn: Session = { user: { emailVerified: true }, access: { browsing: true, signUp: "open" }, loading: false, away: false, left: false };
const visitor: Session = { ...signedIn, user: null };
const at = (address: string, session: Session = signedIn) => { const url = new URL(address, "http://local"); return placeFor(url.pathname, url.searchParams, { ...session, hash: url.hash }); };
const old = (address: string) => { const url = new URL(address, "http://local"); return oldAddress(url.pathname, url.searchParams, url.hash); };

describe("the addresses of the application", () => {
  it("knows its pages and nothing else", () => {
    assert.deepEqual(["/workspace", "/explore", "/agreements/new", "/agreements/a1", "/agreements/a1/checks", "/settlements", "/developers", "/settings", "/settings/administration", "/activity", "/auth", "/auth/register", "/onboarding", "/onboarding/give"].map(pageOf),
      ["workspace", "explore", "draft", "agreement", "agreement", "money", "developers", "account", "administration", "workspace", "entry", "entry", "onboarding", "onboarding"]);
    for (const path of ["/", "/agreements", "/agreements/a1/nothing", "/agreements/a1/checks/more", "/workspace/more", "/settings/other", "/settings/administration/more", "/activity/more", "/auth/other", "/onboarding/other", "/constructor", "/arena"]) assert.equal(pageOf(path), null, path);
  });

  it("only goes on to a page of its own after signing in", () => {
    assert.equal(nextOf("/agreements/a1/work?entry=2"), "/agreements/a1/work?entry=2");
    assert.equal(nextOf("/onboarding/take"), "/onboarding/take");
    // Another site, however it is written, and the door itself.
    for (const next of [null, "", "https://example.com", "//example.com", "/\\example.com", "/\\/example.com", "\\\\example.com", "javascript:alert(1)", "/agreements/..", "/agreements/%2e%2E", "/agreements/a1/../terms", "/workspace?x=\n", "/auth/sign-in", "/nowhere", "/workspace\\..\\..", "workspace"]) assert.equal(nextOf(next), null, String(next));
  });

  it("shows the administration to administrators, and to nobody else that there is one", () => {
    assert.deepEqual(at("/settings/administration", { ...signedIn, user: { emailVerified: true, isAdmin: true } }), { page: "administration" });
    for (const isAdmin of [false, undefined]) assert.deepEqual(at("/settings/administration", { ...signedIn, user: { emailVerified: true, isAdmin } }), { state: "missing" });
    assert.deepEqual(at("/settings/administration", visitor), { to: "/auth/sign-in?next=%2Fsettings%2Fadministration" });
    assert.deepEqual(at("/settings/administration", { ...signedIn, user: { emailVerified: false, isAdmin: true } }), { to: "/auth/verify?next=%2Fsettings%2Fadministration" });
  });
  it("asks visitors to sign in, and remembers where they wanted to go", () => {
    assert.deepEqual(at("/workspace", visitor), { to: "/auth/sign-in" });
    assert.deepEqual(at("/settlements", visitor), { to: "/auth/sign-in?next=%2Fsettlements" });
    assert.deepEqual(at("/agreements/new", visitor), { to: "/auth/sign-in?next=%2Fagreements%2Fnew" });
    // Somebody who just signed out does not want to come back to the same page.
    assert.deepEqual(at("/settlements", { ...visitor, left: true }), { to: "/auth/sign-in" });
  });

  it("lets visitors read only what the deployment allows", () => {
    for (const path of ["/explore", "/developers", "/agreements/a1/terms"]) {
      assert.ok("page" in at(path, visitor), path);
      assert.ok("to" in at(path, { ...visitor, access: { browsing: false, signUp: "invitation" } }), path);
      assert.ok("to" in at(path, { ...visitor, access: null }), path);
    }
  });

  it("waits for the session, and says when the service is away", () => {
    assert.deepEqual(at("/workspace", { ...visitor, loading: true }), { state: "waiting" });
    assert.deepEqual(at("/workspace", { ...visitor, away: true }), { state: "away" });
    // Whoever is signed in already stays where they are.
    assert.deepEqual(at("/workspace", { ...signedIn, away: true }), { page: "workspace" });
    assert.deepEqual(at("/nowhere", { ...visitor, loading: true }), { state: "missing" });
  });

  it("keeps people without a confirmed address at the door", () => {
    const fresh: Session = { ...signedIn, user: { emailVerified: false } };
    assert.deepEqual(at("/workspace", fresh), { to: "/auth/verify" });
    assert.deepEqual(at("/agreements/a1", fresh), { to: "/auth/verify?next=%2Fagreements%2Fa1" });
    assert.deepEqual(at("/auth/verify", fresh), { page: "entry" });
    // Accounts from before addresses were confirmed say nothing about it.
    assert.deepEqual(at("/workspace", { ...signedIn, user: {} }), { page: "workspace" });
  });

  it("keeps the part of a page that an address names", () => {
    // The landing page links to the keys of an account, which were a part of its settings once.
    assert.equal(old("/workspace?view=settings#credentials"), "/developers#keys");
    assert.equal(old("/workspace?view=settings"), "/settings");
    assert.deepEqual(at("/workspace?view=settings#credentials", visitor), { to: "/developers#keys" });
    assert.deepEqual(at("/developers#keys", { ...visitor, access: { browsing: false, signUp: "invitation" } }), { to: "/auth/sign-in?next=%2Fdevelopers%23keys" });
  });

  it("leads every earlier address to its new page", () => {
    const table: Record<string, string | null> = {
      "/workspace?view=task&task=a1": "/agreements/a1", "/workspace?view=task&task=a1&tab=task": "/agreements/a1/terms", "/workspace?view=task&task=a1&tab=proposals": "/agreements/a1/work", "/workspace?view=task&task=a1&tab=evidence": "/agreements/a1/checks",
      "/workspace?view=task&task=a1&tab=review": "/agreements/a1/decision", "/workspace?view=task&task=a1&tab=settlement": "/agreements/a1/payout", "/workspace?view=task&task=a1&tab=other": "/agreements/a1", "/workspace?view=task&task=a1&tab=constructor": "/agreements/a1", "/workspace?view=compose&task=a1&step=reviewers": "/agreements/a1?step=reviewers", "/workspace?view=compose&step=reviewers": "/agreements/new?step=reviewers", "/explore?task=..": null,
      "/workspace?view=profile&appointment=a1": "/agreements/a1", "/explore?task=a1": "/agreements/a1", "/workspace?create=1": "/agreements/new", "/workspace?view=compose": "/agreements/new", "/workspace?view=profile": "/settings", "/workspace?view=administration": "/settings/administration",
      "/workspace?view=accepted": "/settlements", "/workspace?view=notifications": "/activity", "/workspace?verify=t%2B1": "/auth/verify?token=t%2B1", "/workspace?reset=t1": "/auth/reset?token=t1", "/workspace?invite=t1": "/auth/register?token=t1",
      "/workspace?invite=t1&view=tasks&task=a1": "/auth/register?token=t1&next=%2Fagreements%2Fa1", "/workspace?view=task&task=..%2Fx": "/agreements/..%2Fx", "/workspace": null, "/explore": null, "/explore?q=logo": null, "/settings": null, "/workspace?other=1": null,
    };
    for (const [from, to] of Object.entries(table)) {
      assert.equal(old(from), to, from);
      // Nobody is sent from one old address to the next.
      if (to) assert.equal(old(to), null, to);
    }
  });
});
