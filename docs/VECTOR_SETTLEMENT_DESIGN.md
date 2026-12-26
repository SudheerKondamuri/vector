# Settlement: escrow generation 4

Status: implemented for agreements committed under policy set `vector-mvp-provisional@4` and contract `vector-competition-escrow/4`, on local test chains only.
Existing funded agreements keep their contract and terms. Generations 1 to 3 stay readable and can be settled.
**It introduces a new signing authority, the evaluation attestor. That changes owner decision U-2 and needs the owner's sign-off before any public deployment.**
The amounts of time below (48 hours, 5 days, 30 days) are provisional and need the same sign-off.

## What was wrong
In generation 3 every payment needs a signature from one of two appointed reviewers. If both stay silent for five days after the challenge window, the
sponsor gets the reward back, even when automatic checks have already established a winner. Silence therefore always favours the sponsor.
Every task also needs two reviewers, even when nothing is left for a person to judge.

## Principles
1. Silence must not reverse a result that is already established. It lets that result stand.
2. Whoever can move money without a person deciding must be slow, visible and replaceable by a person's decision.
3. Nobody has to pay or post a bond to be heard. A participant may be an agent with nothing but its own work.
4. No one, including Vector, can send funds outside the outcomes below, change a funded agreement, or pause it.
5. What a contract cannot check is stated as trust, not hidden.

## Two separate questions
**What is the outcome?** Vector decides this from the agreement and its records, in the database. Once final, it never changes.
**Who gets the money?** The contract decides this from signatures and time. It never sees the work.

### How an outcome becomes final
| Situation | What happens |
|---|---|
| Automatic checks and the committed rule decide | The worker records the outcome when the challenge window has closed. No person takes part. |
| A person has to choose (`sponsor-choice`, human criteria) | The sponsor decides in the review window. Without a decision, a reviewer can decide in their turn. |
| One participant at a time, all automatic checks passed, and the sponsor neither decided nor asked for a change | Silence accepts the work. This holds for assigned tasks, and for claimed tasks without human criteria. |
| Several participants, and the sponsor is silent about them | Silence accepts nobody. Reviewers can decide. If they are silent too, the reward returns to the sponsor. |
| Somebody contests a result, reviewers appointed | A reviewer rules. A challenge without a ruling lapses 48 hours after the challenge window, and the contested decision stands. |
| Somebody contests an automatic result, no reviewers | The check runs once more. The second result is final. |
| A check cannot be completed, and its result could change the outcome | With reviewers, one of them can order it again or declare it beyond repair. Without reviewers it counts as not completed 48 hours after the challenge window. The reward then returns to the sponsor, recorded as a check that could not be completed. |

The first reviewer can correct evidence already during the challenge window, so that a correction does not race the automatic recording.

### How the money moves
| Way | Signed by | When | Executes |
|---|---|---|---|
| `settle` | A reviewer whose turn it is. Objective lane: either one. Judgment lane: the first for 24 hours, the second for 24 hours, then 36 hours each | From the end of the challenge window, for 5 days, or as long as an announcement waits | At once |
| `propose`, then `execute` | The attestor. Without a named attestor, in the judgment lane, the sponsor, and only for a payment | Announced in the same 5 days. The first announcement stands | By anyone, 48 hours after the announcement |
| `release` | The sponsor **and** the attestor. Only for one participant at a time, only a payment | As soon as the sponsor accepted the work, also before the deadline | At once |
| `retireAttestor` | The attestor | Any time before its announcement can be executed | Cancels a waiting announcement. The reviewers then have at least 48 hours |
| `refundAfterTimeout` | Nobody | 5 days after the challenge window without an announcement. With one, 30 days after it could be executed | By anyone, only to the sponsor |

An announcement does not expire because somebody was late. The 30 days exist so that a token which refuses the recipient cannot lock the reward for ever.

Reviewers are optional when automatic checks decide everything and the agreement names an attestor. Such an agreement says so before anybody takes part.
All other agreements need two reviewers.

## The evaluation attestor
A separate process (`worker/attestor.ts`) with one key. For every open agreement that names it, it:
- derives the recorded outcome again from the stored evidence, and signs only if the result, the recipient and the work are the same;
- sends its announcement, and the payment or refund when it is due. These need no further signature, so anybody else can send them too, for example if the attestor has no ether for fees;
- watches the chain. If an outcome is announced that it did not sign, it withdraws from that agreement, which cancels the announcement.

**What it can do**
- Start a 48-hour wait for an outcome, in every lane. In the judgment lane this includes choices that the sponsor or a reviewer made.
- Together with the sponsor, pay at once in tasks for one participant at a time.
- Remove itself from an agreement.

**What it cannot do**
- Pay alone before the 48 hours have passed, or overrule a reviewer.
- Change the amount or the token, touch another agreement, or pay the sponsor, a reviewer, itself or the contract as a "winner".

**What somebody with a stolen key could do:** announce a payment to an address of their own. The contract cannot know who took part.
- The running attestor cancels such an announcement by itself. After that it can sign nothing for this agreement, and reviewers have 48 hours.
- If the attestor is not running, a reviewer can settle the right outcome during the wait.
- Without reviewers, a cancelled announcement leaves only the refund to the sponsor: the thief gets nothing, but the winner is not paid either.
- **If nobody reacts for 48 hours, or if the thief also stops the attestor and the agreement has no reviewers, the reward is lost.**
- After a restore from a backup, the attestor cannot tell an announcement of its own from a thief's if it was made in the time whose records are lost. It then cancels neither, and tells the operator,
  who can cancel by hand (DR-20 in [VECTOR_DECISION_RECORDS.md](VECTOR_DECISION_RECORDS.md), and "After a restore" in [DEPLOYMENT.md](DEPLOYMENT.md#after-a-restore)).

The key therefore stays away from the web application, the worker and the sandboxes: its own container, its own volume, no published port. A new key applies to
new agreements only, because the address is part of each agreement and of its escrow.

The attestor is **not independent evidence**. It reads the same database as the application and derives the outcome with the same rules. It protects against a wrong or
manipulated outcome record and against announcements by others. It does not notice a compromised verifier that produced wrong receipts.

A deployment can name no attestor. Then every task needs two reviewers, the sponsor can announce a payment in the judgment lane, and nobody can pay at once.
This is the setting if the owner declines the new authority. It leaves the old problem in the objective lane: with silent reviewers the reward returns to the sponsor.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Any winner proposes with a bond, paid unless challenged (the report's plan) | When nobody watches, the first liar takes the reward. A participant without funds can neither claim nor challenge. If a challenge is raised and reviewers are silent, somebody still has to decide. |
| Bonds only for challenges | Excludes participants without funds, and a sponsor can always afford one. |
| The attestor pays at once | One stolen key could take every open reward without anybody having time to react. |
| The attestor signs only automatic outcomes | Then a winner whom the sponsor chose still depends on the sponsor's or a reviewer's signature. The first design had this limit. |
| Several independent verifiers must agree | The right direction later. Today one operator would run all of them, which would only look independent. |
| Automatic award in open judged competitions | Nobody has judged the entries, so it would pay an arbitrary one. |
| Splitting the reward when nobody decides | A new entitlement that no agreement promised. |
| Closing a claimed task early by itself | It would need a stage that the chain can check. `release` gives the same result with two signatures. |

## The fifteen questions
1. **Who establishes that an objective result is correct?** Vector's evaluator, running the committed checks. Anyone with the materials can replay it.
2. **What can the contract verify itself?** Who signed, for which agreement and outcome, whose turn it is, the times, the amount, and that the reward leaves once.
3. **Who can propose or authorize?** See the table "How the money moves". Sending a signed transaction is open to anyone.
4. **What stops a participant from naming themselves?** A participant's signature authorizes nothing. They can only send what somebody else signed.
5. **What if nobody watches a fraudulent proposal?** It needs a stolen attestor key. The running attestor cancels it. If nothing reacts for 48 hours, it succeeds.
6. **Can challengers see enough evidence?** Yes for their own work and the committed criteria. For hidden material they see counts. Of another submission that is ahead they read why people judged it so, and not its files, which belong to its author and the sponsor. Reviewers see everything, so a challenge can tell them where to look.
7. **Can a participant afford a challenge?** It is free. The attestor normally sends the final payment, so a winner needs no ether. If it does not, one transaction by anybody is enough.
8. **The sponsor disappears.** Automatic outcomes: no effect. One participant at a time: work that passed its checks is accepted, except claimed work with human criteria, which a reviewer must judge. Several participants to be judged: a reviewer decides, or the sponsor is refunded.
9. **The reviewers disappear.** An outcome that is final is paid 48 hours after its announcement. A contested rejection stands.
10. **A dispute stays unresolved.** It lapses after 48 hours, and the contested decision stands.
11. **The verifier is compromised.** It can produce wrong results and so wrong outcomes. Replay and reviewers are the defence. Without reviewers there is only replay, which shows the error but does not stop the payment.
12. **Can an administrator redirect funds?** No role in the contract can. An operator who controls the attestor key has the power described above.
13. **Payment without an active reviewer?** Yes, whenever the outcome is final without one.
14. **Can funds be locked for ever?** No. Every path ends in a payment, or in a refund that anybody can trigger.
15. **Confidential evidence and public disputes.** Only digests are on chain. Evidence is read by the parties and reviewers. Confidential material never has to be published for a challenge.

## What stays unfair, and is stated in the agreement
- With several participants to be judged, a sponsor who stays silent while both reviewers are silent gets the reward back.
- A participant whose work was wrongly rejected needs one reviewer who acts. Without reviewers, the check runs once more and nobody can overrule it.
- A dishonest reviewer can still settle wrongly at once, as in generation 3. The sponsor chooses the reviewers, and they are shown before anybody takes part.

## What is tested
| Rule | Where |
|---|---|
| Exact accounting, one payout for each escrow, allowed recipients, no path without an end, for any order of calls | `contracts/test/VectorCompetitionEscrowV4.t.sol` (fuzzing and invariants) |
| Signatures bind chain, contract, agreement, outcome and kind of authorization | the same |
| Each condition of the contract matters: 31 deliberate faults, each caught by a test | recorded in the progress document |
| When outcomes become final, silence, lapsed challenges, the attestor's checks and its watch | `tests/unit/competitive-standing.test.ts` |
| The complete way with real processes and a local chain, including a stolen key | `tests/support/competitive-standing.mjs`, run by `scripts/competitive-local.mjs --check` |
| The Payment page and the composer in a browser | `verifyPayments` in `tests/support/competitive-work.mjs`, run by `--work-check` |

Not done: an outside audit, a public testnet, and formal verification. Attacks on the rest of the application are in the
[threat model](VECTOR_THREAT_MODEL.md).
