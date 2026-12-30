import { describe, expect, it } from "vitest";
import { deriveLifecycle, type LifecycleInput } from "../../lib/competitive/lifecycle";
import { formerText, givenOf, rolesOf, usedBy, walletDoes } from "../../lib/app-data/account";
import { sponsorText } from "../../lib/app-data/judge";
import type { Lists } from "../../lib/app-data/board";
import type { SponsoredTaskSummary, WalletStatus } from "../../lib/app-data/types";

const HOUR = 3_600_000, NOW = Date.parse("2026-12-30T12:00:00.000Z");
/** An agreement of the account, with the lifecycle that the server itself derives from what the escrow contract says. */
const given = (escrowStatus: number | null, state: LifecycleInput["state"] = "committed") => ({ lifecycle: deriveLifecycle({
  state, escrowStatus, fundingPlanned: escrowStatus !== null, resolution: null, now: BigInt(NOW / 1000), clock: "chain",
  draft: { submissionDeadline: new Date(NOW + 48 * HOUR).toISOString(), reviewHours: 24, challengeHours: 48 } as LifecycleInput["draft"],
}) }) as Pick<SponsoredTaskSummary, "lifecycle">;
type Part = Pick<Lists, "tasks" | "reservations" | "proposals" | "appointments">;
const nothing: Part = { tasks: [], reservations: [], proposals: [], appointments: [] };
const part = (some: Partial<Record<keyof Part, unknown[]>>) => ({ ...nothing, ...some }) as Part;

describe("what others read about this account as a sponsor", () => {
  /** The server counts by the state of the escrow: 1 to 5 paid in, 2 paid out, 3 and 5 returned, 4 not settled in time (`sponsorRecord` in lib/competitive/marketplace.ts). */
  it("counts every state of the escrow as the server counts it for others", () => {
    expect(givenOf([given(1)])).toEqual({ funded: 1, paid: 0, returned: 0, unsettled: 0 });
    expect(givenOf([given(2)])).toEqual({ funded: 1, paid: 1, returned: 0, unsettled: 0 });
    expect(givenOf([given(3)])).toEqual({ funded: 1, paid: 0, returned: 1, unsettled: 0 });
    expect(givenOf([given(4)])).toEqual({ funded: 1, paid: 0, returned: 0, unsettled: 1 });
    expect(givenOf([given(5)])).toEqual({ funded: 1, paid: 0, returned: 1, unsettled: 0 });
  });
  it("leaves out what was never paid in", () => {
    expect(givenOf([given(null, "draft"), given(null, "abandoned"), given(null), given(0)])).toEqual({ funded: 0, paid: 0, returned: 0, unsettled: 0 });
  });
  it("says it in a sentence that does not speak of other agreements", () => {
    expect(sponsorText(givenOf([given(2), given(1), given(1)]), "agreement")).toBe("Three agreements with a reward in escrow: one paid a winner and two are still open.");
    expect(sponsorText(givenOf([given(2)]), "agreement")).toMatch(/^One agreement with a reward in escrow: /);
    expect(sponsorText(givenOf([given(2)]))).toMatch(/^One other agreement with a reward in escrow: /);
    expect(sponsorText(givenOf([]), "agreement")).toBe("This is the first agreement that this sponsor has paid in here.");
  });
});

describe("what somebody does here", () => {
  it("is nothing until they did something", () => { expect(rolesOf(nothing)).toEqual([]); });
  it("needs a reward that was paid in, a place or an offer, and a yes to a request", () => {
    expect(rolesOf(part({ tasks: [given(null, "draft"), given(null)] }))).toEqual([]);
    expect(rolesOf(part({ tasks: [given(1)] }))).toEqual(["sponsor"]);
    expect(rolesOf(part({ reservations: [{}] }))).toEqual(["participant"]);
    expect(rolesOf(part({ proposals: [{}] }))).toEqual(["participant"]);
    expect(rolesOf(part({ appointments: [{ accepted: false }] }))).toEqual([]);
    expect(rolesOf(part({ appointments: [{ accepted: false }, { accepted: true }] }))).toEqual(["reviewer"]);
    expect(rolesOf(part({ tasks: [given(2)], reservations: [{}], appointments: [{ accepted: true }] }))).toEqual(["sponsor", "participant", "reviewer"]);
  });
});

describe("what the wallet does", () => {
  it("speaks of what this person does, and of both sides when nothing happened yet", () => {
    expect(walletDoes(["participant"])).toBe("Rewards that you win go there.");
    expect(walletDoes(["reviewer"])).toBe("You sign outcomes with it.");
    expect(walletDoes(["sponsor", "reviewer"])).toBe("Rewards that you give are paid from it, and come back to it if nobody wins. You sign outcomes with it.");
    expect(walletDoes([])).toBe("Rewards that you win will go there, and rewards that you give will be paid from it.");
  });
  it("says how much hangs on it", () => {
    expect([0, 1, 7].map(usedBy)).toEqual(["No running agreement uses it.", "One running agreement uses it.", "Seven running agreements use it."]);
  });
  it("says of a replaced wallet whether somebody still needs it", () => {
    const former = (agreements: number): WalletStatus["former"][number] => ({ address: "0x1", until: "2026-12-30T10:00:00.000Z", agreements });
    expect(formerText(former(0))).toMatch(/^In use until .+\. Nothing needs it any more\.$/);
    expect(formerText(former(1))).toMatch(/One running agreement still needs it\. Keep it available to sign or receive funds\.$/);
    expect(formerText(former(3))).toMatch(/Three running agreements still need it\. Keep it available to sign or receive funds\.$/);
  });
});
