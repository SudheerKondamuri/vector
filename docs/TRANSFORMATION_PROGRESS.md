# Interface transformation: mapping, plan and progress

Version 2 of the prototype was approved as the design direction on 2026-12-30. This file says how it becomes the real application, and where the work stands.

- **Status:** the frame, the way in, the first steps, the workspace, Explore, the whole agreement page, the writing page, Money and Developers run in the real application on real data. Account, administration and the notification tray now use the same interface. Compatibility and journey checks are next.
- **Branch:** `design/product-experience`, local only. Pushing, merging to `main` and deploying need the owner's approval.
- **Recoverable versions (local tags):** `app-before-redesign` (`1dc9bdb`), `prototype-v1` (`a37ccaf`), `prototype-v2` (`461186b`). The reference is `prototype/`.

## Where every part of the prototype goes

All API paths are under `/api/marketplace/v2/`. The server decides every permission; the interface only shows its `actions` and `eligibility`.

| Prototype | Address | Real source | Who |
|---|---|---|---|
| Way in, knot from the address | `/auth/sign-in`, `register`, `recover`, `reset`, `verify` | session, register, forgot, reset, verify; `access.signUp` decides whether an invitation is asked for | everybody |
| First steps by role | `/onboarding` | wallet, credentials, drafts, appointments | signed in |
| What waits, board | `/workspace` | `inbox`, `tasks`, `participation`, `appointments`, new lines (gap 2) | signed in |
| Explore | `/explore` | `discovery` | also visitors, if `access.browsing` |
| Agreement, six stages | `/agreements/ID/STAGE?entry=` | `discovery/ID`, `reviews/ID`, `settlements/ID`, evidence, proposals | role from the server |
| Draft, reviewers, deposit | `/agreements/new`, `/agreements/ID` | task drafts (`If-Match`), materials, setup check, commit, funding | sponsor |
| Money | `/settlements` | `lifecycle.reward`, `settlements/ID`, accepted work | signed in |
| Developers, keys | `/developers` | capabilities, credentials, `lib/app-data/cli-commands.ts` | also visitors |
| Account, wallet, sessions, administration | `/settings` | session, wallet, operations, invitations, reviewer grants | signed in, administration for administrators |
| Notifications tray | frame, `/activity` | notifications | signed in |

## Decisions

1. One route group with one client layout, so that the frame, the strands and the cords stay mounted from page to page. Inside it a small router of its own (`components/app/route.tsx`) changes the address with `history.pushState` and picks the page, so nothing is loaded again and every movement can be drawn. The pages of the Next router only carry the titles for the first load. Until everything is replaced an address is either entirely new or entirely as before (`components/app/earlier.tsx`).
2. The data layer in `lib/app-data` stays. A small cache in front of it shows what is already known at once and refreshes it, so that an agreement opens with the line the board already drew.
3. The landing page reaches the application with `next/link`, in the same document. Its classes all start with `vec-`; the application's do not. Element rules are scoped to the application's root. A test must show that no application rule matches anything on the landing page, plus a picture comparison.
4. Instrument Sans is loaded by the application's layout only, not on the landing page.
5. Old addresses keep working by redirects: `/workspace?view=task|compose|profile|notifications|accepted|administration`, `&task=`, `&tab=`, `&step=`, `?create=1`, `?appointment=`, `?invite=`, `?reset=`, `?verify=`, `/explore?task=`, `/arena`, `/agents`, `/escrows`, `/activity`, `/settings`.

## Gaps

1. **Contradictory escrow states.** The prototype derives them from the phase alone. One function must name the money everywhere, from `lifecycle.funded`, `lifecycle.phase` and, where loaded, `SettlementView.progress` or `FundingStatusView`. Test all 18 phases and every progress state.
2. **Lines on the board.** Lists do not say how each participant did. Add a backward-compatible read beside `inbox`, which already evaluates each running agreement from recorded data without asking the chain.
3. `courseOf` and `rowOf` know only some phases and use a frozen time.
4. **Explore** offers "kind of work" and "pays at least", which `discovery` refuses today. Add optional parameters with tests.
5. **Functions the prototype does not show** and that must keep a place: administration, invitations, reading without an account, email confirmation, templates, GitHub, folder and file materials, hidden inputs, structured check settings, setup check, follow-up, copy, delete and abandon, reviewer replacement, change requests and revisions, retry and correction of checks, independent assessment, finalize, sign, announce, release, withdraw, timeout refund, reconcile, extend and release a place, withdraw a proposal, wallet replacement and several wallets, accepted work, evidence export and replay, decision history, "also possible" items, restored-from-backup notice, incomplete lists, paging.
6. A credential had no recorded last use. It has one now (migration 034), so the first steps say when a key was used, and never that an agent is connected.

## Order of work

- [x] 1. Tokens, font, scoped styles, layout, cache, movement, frame, palette, tray
- [x] 2. Way in, email confirmation, invitation, landing transition
- [x] 3. Onboarding. The key comes after the wallet and right before the commands that need it, because it is shown only once. The first sentence becomes a draft on the server
- [x] 4. Workspace and board, with gaps 1, 2 and 3
- [x] 5. Explore, with gap 4
- [x] 6. Agreement: terms, work, checks, decision, objections, payout
- [x] 7. Draft, materials, checks, reviewers, deposit
- [x] 8. Money and accepted work
- [x] 9. Developers and keys. The session on the page is a recording of real calls: `node scripts/record-session.mjs ACCESS.json` makes it again against a running demo stack
- [x] 10. Account, wallet, notifications, administration
- [ ] 11. Old addresses, states, phones, accessibility, performance
- [ ] 12. Journeys and browser tests moved to the new interface with the same assertions; full checks; owner's guide and design notes; owner's review

Each slice is compared with the prototype in a real browser (also Firefox and 390 px), tested and committed before the next one.

## Verification on 30 December 2026

- Slice 10, Node 26.8.1. `vitest run tests/unit/app- --maxWorkers=2` passed 268 tests in 20 files. TypeScript reported no errors. Local demo on port 43900, Chromium and Firefox, reduced motion. Checked administration at 1440 and 390 px, account at 1440 and 390 px, and the activity tray at 390 px. The axe WCAG A/AA and best-practice scans returned no violations and the document widths fit. These scans do not cover a screen reader. The capture process exited 143 after writing all ten results.
- A Chromium check delayed a real sponsor wallet response and switched the browser session to a participant. A simulated discovery 401 forced revalidation. The participant's wallet stayed visible after the earlier response arrived. The first test harness closed its route prematurely. Repeating with a persistent route completed. No real wallet or external chain used.
