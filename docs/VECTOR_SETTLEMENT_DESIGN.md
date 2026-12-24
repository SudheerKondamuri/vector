# Settlement design: escrow generation 4

Status: design, written before revisions and participation modes because they decide who can be owed money. Nothing here is implemented yet.
It applies only to agreements committed under a new policy set and a new contract. Existing funded agreements keep their contract and terms.
**It introduces a new signing authority, the evaluation attestor. That changes owner decision U-2 and needs the owner's sign-off before any public deployment.**

## What is wrong today
In generation 3 every payment needs a signature from one of two appointed reviewers. If both stay silent for five days after the challenge window, the
sponsor gets the reward back, even when automatic checks have already established a winner. Silence therefore always favours the sponsor.
The contract cannot tell a right outcome from a wrong one. It trusts the reviewers, and in the objective lane either one alone can settle at once.

## Principles
1. Silence must not reverse a result that is already established. It lets that result stand.
2. Whoever can move money without a person deciding must be slow, visible and replaceable by a person's decision.
3. Nobody has to pay or post a bond to be heard. A participant may be an agent with nothing but its own work.
4. No one, including Vector, can send funds outside the outcomes below, change a funded agreement, or pause it.
5. What a contract cannot check is stated as trust, not hidden.

## The mechanism
The contract keeps `settle`: a reviewer's signature executes at once, as today. It gains a slower path.

- **Propose.** From the end of the challenge window, anyone can post an outcome signed by the authority that the agreement allows for it.
- **Wait 48 hours.** The proposal is public on chain. A reviewer whose turn it is can settle differently at any moment, and that ends the matter.
- **Execute.** After the wait, anyone can execute the proposal. It cannot expire because somebody was late.

| Lane | Fixed when | May sign a proposal | For which outcome |
|---|---|---|---|
| Objective | first-valid or best-measured, no human criterion | evaluation attestor | pay the winner; refund, nothing eligible; refund, verification unresolved |
| Judgment | a person decides, several may compete | sponsor | pay the participant the sponsor selected |
| Assigned | a person decides, one participant holds the task (3.2) | sponsor | pay that participant |
| | | evaluation attestor | pay that participant, only when every automatic check passed and the sponsor made no decision in the review window |

An unruled challenge lapses at the end of the 48-hour authorization period, and the decision it contested stands. Until then an open challenge prevents a
frozen resolution, so nothing is attested. The sponsor can sign earlier than that: reviewers can still settle differently during the wait.

Refunds without a signature stay as the last resort: five days after the challenge window when nothing was proposed. When a proposal exists, the refund
opens 30 days after it became executable, so that a token which refuses the recipient cannot lock the funds for ever.

Reviewers become optional in the objective lane. An agreement without them says so before anybody takes part: nobody can overrule the attestor, and a
challenge can only lead to a repeated evaluation. The other lanes keep two reviewers.

## The evaluation attestor
- A key of the deployment. Its address is part of the manifest and is stored per escrow at funding, so the sponsor and every participant accept it knowingly.
- It signs only a resolution that Vector has frozen, and only for the lanes and outcomes in the table.
- It cannot act before the challenge window ends, shorten the wait, overrule a reviewer, choose an amount or token, or touch other agreements.
- **What it could do if stolen or dishonest:** name any recipient other than the sponsor, the reviewers and the contract. The contract cannot know who took part.
  The funds are lost if no reviewer settles within 48 hours of the public proposal. Without reviewers there is no such defence.
- It runs apart from the web application, the worker and the sandboxes, with read access to frozen resolutions. A replacement key applies to new agreements only.
- An agreement can name no attestor. It then works like generation 3 plus the sponsor's own proposals. This is the setting if the owner declines the new authority.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Any winner proposes with a bond, paid unless challenged (the report's plan) | When nobody watches, the first liar takes the reward. A participant without funds can neither claim nor challenge. If a challenge is raised and reviewers are silent, somebody still has to decide. |
| Bonds only for challenges | Excludes participants without funds, and a sponsor can always afford one. |
| The attestor pays at once | One stolen key could take every open reward without anybody having time to react. |
| Several independent verifiers must agree | The right direction later. Today one operator would run all of them, which would only look independent. |
| Automatic award in open judged competitions | Nobody has judged the entries, so it would pay an arbitrary one. |
| Splitting the reward when nobody decides | A new entitlement that no agreement promised. |

## The fifteen questions
1. **Who establishes that an objective result is correct?** Vector's evaluator, running the committed checks. Anyone with the materials can replay it.
2. **What can the contract verify itself?** Who signed, for which agreement, lane and outcome, the times, the amount, and that funds leave once.
3. **Who can propose or authorize?** Reviewers authorize. The attestor and the sponsor propose, each only as in the table.
4. **What stops a participant from naming themselves?** A participant's signature authorizes nothing. They can only submit what somebody else signed.
5. **What if nobody watches a fraudulent proposal?** It needs a stolen attestor key, or a sponsor paying whom they like from their own funds. The first succeeds after 48 hours. Vector alerts on any proposal it did not make.
6. **Can challengers see enough evidence?** Yes for their own work and the committed criteria. For hidden material they see counts, and reviewers see everything.
7. **Can a participant afford a challenge?** It is free. Executing a proposal costs one transaction, and anybody may pay for it.
8. **The sponsor disappears.** Objective: no effect. Assigned: automatic checks passed and silence accepts the work. Open and judged: reviewers assess in the sponsor's place; if they are silent too, the sponsor is refunded.
9. **The reviewers disappear.** Objective: paid 48 hours after the proposal. Judged: the sponsor's selection is paid. A disputed rejection stands and is refunded.
10. **A dispute stays unresolved.** It lapses after 48 hours, and the contested decision stands.
11. **The verifier is compromised.** It can produce wrong results and so wrong attestations. Replay and reviewers are the defence; without reviewers, only replay, which shows the error but does not stop the payment.
12. **Can an administrator redirect funds?** No role in the contract can. An operator who controls the attestor key has the power described above.
13. **Payment without an active reviewer?** Yes in the objective lane and for assigned work. In judged competitions it needs the sponsor.
14. **Can funds be locked for ever?** No. Every path ends in a payment or in a refund that anybody can trigger.
15. **Confidential evidence and public disputes.** Only digests are on chain. Evidence is read by the parties and reviewers; confidential material never has to be published for a challenge.

## What remains unfair, on purpose stated
- In an open judged competition, a sponsor who stays silent while both reviewers are silent gets the reward back. Participants are told before they reserve.
- A participant whose work was wrongly rejected needs one reviewer who acts.
- A dishonest reviewer can still settle wrongly at once, as in generation 3. The reviewers are chosen by the sponsor and shown before anybody takes part.

## Accounting rules to test
Every escrow pays exactly its reward, once, to one of the allowed addresses; the contract's balance equals the sum of open escrows; signatures bind chain,
contract, agreement and outcome; no signature is usable for another kind of authorization; no call sequence leaves an escrow without an end.

## Open question for Phase 4: tasks with one participant
Since 3.2 a task can have one participant at a time (`claim`, `assigned`). When the sponsor has accepted that person's work, nobody else can still win, yet the current stages
wait for the submission deadline and the review periods. Generation 4 should let such a task close when the sponsor accepts, or when automatic checks passed and nothing else is
left to judge. The deadline sealed in the agreement stays the latest moment, and the time for challenges and proposals starts at the earlier close. This needs a stage
that the chain can check, because the escrow computes its periods from the committed deadline.
