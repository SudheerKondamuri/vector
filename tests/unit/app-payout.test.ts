import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { fundsOf } from "../../lib/app-data/funds";
import { moneyRules, movesOf, standsOf, wayOf, type Reward } from "../../lib/app-data/payout";
import type { DiscoveryTask, ReviewView, SettlementView, StandingSettlement } from "../../lib/app-data/types";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
const policies = (settlement: object = {}) => ({ settlement: { id: "reviewer-authorized@2", lane: "judgment", ...settlement }, fallback: { availableAt: "2027-01-20T10:00:00.000Z", limitations: [] }, participation: { mode: "open" } });
const task = (more: object = {}) => ({ title: "A page", deliverables: [{ name: "page.md", format: "markdown" }], selection: { method: "sponsor-choice", rules: "The clearest one wins." }, policies: policies(),
  schedule: [{ stage: "challenge", endsAt: "2027-01-15T10:00:00.000Z" }], ...more }) as unknown as DiscoveryTask;
const review = (more: object = {}) => ({ role: "sponsor", candidates: [{ id: A, outcomes: [] }, { id: B, outcomes: [] }], revisions: {}, ownSubmission: null, disputes: [], resolution: null, current: null, choosing: false, actions: {}, ...more }) as unknown as ReviewView;
const standing = (more: object = {}) => ({ lane: "judgment", attestor: "0xattestor", reviewed: true, proposer: { role: "attestor", address: "0xattestor" }, attestorWithdrawn: false, signed: false, announced: null, releaseRequested: false, releaseAgreed: false, sponsorCanAnnounce: false, transactions: {}, ...more }) as unknown as StandingSettlement;
const FUNDED = { event: "funded", txHash: "0xf", blockNumber: "4", logIndex: 0, observedAt: "2027-01-02T10:00:00.000Z" };
const settlement = (state: string, more: object = {}) => ({ status: "confirmed", progress: { state, text: "The words of the server." }, history: [FUNDED], authorization: null, authorizations: [], standing: null, next: null, ...more }) as unknown as SettlementView;
const reward = (phase: string, more: Partial<Reward> = {}): Reward => ({ task: task(), phase: phase as Reward["phase"], review: null, settlement: null, funds: fundsOf({ phase: phase as Reward["phase"] }, more.settlement as SettlementView | null), ...more });
const states = (given: Reward) => wayOf(given).map(item => `${item.id}:${item.state}`);

describe("the way of the reward", () => {
  it("names one next step, and only for what is still open", () => {
    assert.deepEqual(states(reward("awaiting-funding")), ["in:now", "final:later", "out:later"]);
    assert.deepEqual(states(reward("funding-unconfirmed")), ["in:now", "final:later", "out:later"]);
    assert.deepEqual(states(reward("open")), ["in:done", "final:now", "out:later"]);
    assert.deepEqual(states(reward("resolved")), ["in:done", "final:done", "out:now"]);
    assert.deepEqual(states(reward("paid")), ["in:done", "final:done", "out:done"]);
    assert.deepEqual(states(reward("refunded")), ["in:done", "final:done", "out:done"]);
    for (const phase of ["abandoned", "funding-lapsed"]) assert.deepEqual(states(reward(phase)), ["in:missed"]);
    // Nobody settled it: the outcome never became final, and that stands there.
    assert.deepEqual(states(reward("resolution-overdue")), ["in:done", "final:missed", "out:now"]);
    assert.deepEqual(states(reward("timeout-refunded")), ["in:done", "final:missed", "out:done"]);
  });

  it("shows a signature only for whoever has a part, and as done only when it is recorded", () => {
    const won = review({ resolution: { winner: B, status: "winner" } });
    assert.deepEqual(states(reward("resolved", { review: won, settlement: settlement("unsigned") })), ["in:done", "final:done", "signed:now", "out:later"]);
    const signed = settlement("ready", { authorization: { validUntil: "2027-01-16T10:00:00.000Z" }, authorizations: [{ stage: "primary" }] });
    assert.deepEqual(states(reward("resolved", { review: won, settlement: signed })), ["in:done", "final:done", "signed:done", "out:now"]);
    assert.match(wayOf(reward("resolved", { review: won, settlement: signed }))[2].text, /until .*16 January/);
    assert.match(wayOf(reward("resolved", { review: won, settlement: signed }))[1].text, /^Participant 2 wins\.$/);
    assert.equal(wayOf(reward("resolved", { review: review({ role: "participant", ownSubmission: B, resolution: { winner: B, status: "winner" } }), settlement: signed }))[1].text, "You win.");
  });

  it("follows an announcement, and a payment that the sponsor asked for at once", () => {
    const won = review({ resolution: { winner: B, status: "winner" } });
    assert.deepEqual(states(reward("resolved", { review: won, settlement: settlement("unsigned", { standing: standing() }) })), ["in:done", "final:done", "signed:now", "announced:later", "out:later"]);
    const announced = settlement("announced", { standing: standing({ signed: true, announced: { readyAt: "2027-01-17T10:00:00.000Z", executable: false, matches: true, recordsLost: null } }), history: [FUNDED, { ...FUNDED, event: "proposed", txHash: "0xp" }] });
    const way = wayOf(reward("announced", { review: won, settlement: announced }));
    assert.deepEqual(way.map(item => `${item.id}:${item.state}`), ["in:done", "final:done", "signed:done", "announced:done", "out:now"]);
    assert.equal(way[3].hash, "0xp");
    assert.match(way[3].text, /can be sent from/);
    assert.deepEqual(states(reward("resolved", { review: won, settlement: settlement("release-requested", { standing: standing({ releaseRequested: true }) }) })), ["in:done", "final:done", "signed:done", "confirmed:now", "out:later"]);
  });

  it("ends with the transaction that moved the money, and says where it went", () => {
    const paid = settlement("settled", { status: "paid", authorizations: [{ stage: "primary" }], history: [FUNDED, { ...FUNDED, event: "paid", txHash: "0xe", observedAt: "2027-01-16T10:00:00.000Z" }] });
    const way = wayOf(reward("paid", { review: review({ resolution: { winner: A, status: "winner" } }), settlement: paid }));
    assert.deepEqual(way.map(item => item.state), ["done", "done", "done", "done"]);
    assert.deepEqual([way.at(-1)!.title, way.at(-1)!.hash], ["Paid out", "0xe"]);
    // A winner was recorded, but nobody signed in time. The reward went back, so it is not called a payment.
    const late = reward("timeout-refunded", { review: review({ role: "participant", ownSubmission: A, resolution: { winner: A, status: "winner" } }), settlement: settlement("settled", { status: "timeout-refunded" }) });
    assert.equal(wayOf(late).at(-1)!.title, "Back to the sponsor");
    assert.match(standsOf(late).text, /You had won, but you were not paid\.$/);
    assert.equal(standsOf(late).title, "Returned to the sponsor");
  });

  it("does not guess while the chain says something that Vector has not read", () => {
    const unread = reward("resolved", { settlement: settlement("unread", { status: "awaiting-reconciliation" }), review: review({ resolution: { winner: A, status: "winner" } }) });
    assert.deepEqual([standsOf(unread).title, wayOf(unread).at(-1)!.state], ["Not known right now", "now"]);
    assert.match(wayOf(unread).at(-1)!.text, /still reading/);
  });

  it("uses one wording for the same state on every page", () => {
    const held = settlement("held", { progress: { state: "held", text: "The reward is held in escrow. The outcome becomes final after the challenge window." } });
    assert.equal(fundsOf({ phase: "challenge" }, held).text, "The whole reward is in escrow. The outcome becomes final when nobody can object any more.");
    const open = settlement("undecided", { progress: { state: "undecided", text: "The outcome is not final yet, because a challenge, a decision or a check is still open." } });
    assert.equal(fundsOf({ phase: "primary-review" }, open).text, "The outcome is not final yet: an objection, a decision or a check is still open.");
    assert.equal(standsOf(reward("challenge", { settlement: held })).text, "The sponsor chooses among the deliveries that meet every requirement.");
  });
});

describe("what somebody can do for the money", () => {
  const kinds = (given: ReviewView, money: SettlementView) => movesOf({ task: task(), review: given, settlement: money }).map(item => item.kind);
  it("offers nothing without a part in it", () => { assert.deepEqual(movesOf({ task: task(), review: null, settlement: null }), []); });

  it("leads a reviewer from what is open to the signature", () => {
    const actions = { rule: true, assessIndependently: true };
    const open = review({ role: "reviewer", actions, disputes: [{ outcome: null, lapsed: false }, { outcome: "dismissed" }], candidates: [{ id: A, outcomes: [{ status: "pending-human-review" }] }] });
    assert.deepEqual(kinds(open, settlement("undecided")), ["rule", "judge"]);
    assert.equal(movesOf({ task: task(), review: open, settlement: settlement("undecided") })[0].title, "One objection waits for your ruling");
    assert.deepEqual(kinds(review({ role: "reviewer", actions: { finalize: true }, choosing: true }), settlement("undecided")), ["choose"]);
    const final = movesOf({ task: task(), review: review({ role: "reviewer", actions: { finalize: true }, current: { winner: B, status: "winner" } }), settlement: settlement("undecided") });
    assert.deepEqual([final[0].kind, final[0].text.startsWith("Participant 2 wins.")], ["final", true]);
    assert.match(movesOf({ task: task(), review: review({ role: "reviewer", actions: { finalize: true }, current: { winner: null, status: "no-eligible" } }), settlement: settlement("undecided") })[0].text, /goes back to the sponsor/);
    const decided = review({ role: "reviewer", actions: { sign: true }, resolution: { winner: B, status: "winner" } });
    assert.deepEqual(kinds(decided, settlement("unsigned")), ["sign"]);
    assert.deepEqual(kinds(decided, settlement("ready", { authorization: { validUntil: "2027-01-16T10:00:00.000Z" }, next: { action: "settle" } })), ["send"]);
  });

  it("calls a refund a refund", () => {
    const nobody = review({ role: "reviewer", actions: { sign: true }, resolution: { winner: null, status: "no-eligible" } });
    const [sign, send] = movesOf({ task: task(), review: nobody, settlement: settlement("ready", { next: { action: "settle" } }) });
    assert.deepEqual([sign.title, send.button, send.done], ["Sign the refund", "Send the refund", "The reward went back to the sponsor."]);
  });

  it("puts stopping a wrong announcement first, and the refund for silence says why", () => {
    const wrong = movesOf({ task: task(), review: review({ role: "reviewer", actions: { sign: true }, resolution: { winner: B, status: "winner" } }), settlement: settlement("contradicted", { next: { action: "withdraw-attestor" }, standing: standing() }) });
    assert.deepEqual(wrong.map(item => [item.kind, item.button])[0], ["send", "Cancel the announcement"]);
    assert.equal(movesOf({ task: task(), review: review(), settlement: settlement("refundable", { next: { action: "timeout-refund" } }) })[0].button, "Return the reward");
  });

  it("lets the sponsor pay at once only until they have asked for it", () => {
    const sponsor = review({ actions: { release: true }, current: { winner: B, status: "winner" } });
    assert.equal(movesOf({ task: task(), review: sponsor, settlement: settlement("held", { standing: standing() }) })[0].title, "Pay Participant 2 without waiting");
    assert.deepEqual(kinds(sponsor, settlement("release-requested", { standing: standing({ releaseRequested: true }) })), []);
    assert.deepEqual(kinds(review(), settlement("unsigned", { standing: standing({ sponsorCanAnnounce: true, attestor: null, proposer: { role: "sponsor", address: "0xs" } }) })), ["sign-payment"]);
  });
});

describe("who can move the money", () => {
  const who = (settlement: object) => moneyRules(policies(settlement) as unknown as DiscoveryTask["policies"]).who;
  it("says what each signer can do, and does not hide the attestor", () => {
    assert.match(who({}), /reviewer whose turn it is\. Vector has no key to it\.$/);
    assert.match(who({ lane: "objective" }), /one of the two reviewers/);
    const attended = who({ id: "standing-outcome@1", attestor: "0xattestor", reviewed: true, release: true });
    assert.match(attended, /If none of them does, Vector’s attestor signs it: everybody can see it on the chain for 48 hours/);
    assert.match(attended, /accepted work paid sooner, together with the attestor\.$/);
    assert.doesNotMatch(attended, /asks nobody at Vector|no key/);
    assert.match(who({ id: "standing-outcome@1", attestor: "0xattestor", reviewed: false }), /^Only the escrow contract can\. Vector’s attestor signs the outcome/);
    assert.match(who({ id: "standing-outcome@1", attestor: null, reviewed: true }), /the sponsor can sign the payment to the winner/);
  });
  it("says from when the reward can go back, and that an announcement moves that", () => {
    assert.match(moneyRules(policies() as unknown as DiscoveryTask["policies"]).late!, /20 January.*a winner then goes unpaid\.$/);
    assert.match(moneyRules(policies({ id: "standing-outcome@1", reviewed: true }) as unknown as DiscoveryTask["policies"]).late!, /30 days after/);
    assert.equal(moneyRules(null).late, null);
  });
});
