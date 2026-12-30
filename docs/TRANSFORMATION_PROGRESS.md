# Interface transformation: mapping, plan and progress

Version 2 of the prototype was approved as the design direction on 2026-12-30. This file says how it becomes the real application, and where the work stands.

- **Status:** the frame, the way in, the first steps, the workspace, Explore, the whole agreement page, the writing page, Money and Developers run in the real application on real data. Account, administration and the notification tray use the same interface, and the earlier one is removed. Steps 1 to 11 are done. Step 12 is open and starts when the owner says so: the long journeys, the remaining suites and the owner's review.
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

1. One route group with one client layout, so that the frame, the strands and the cords stay mounted from page to page. Inside it a small router of its own (`components/app/route.tsx`) changes the address with `history.pushState` and picks the page, so nothing is loaded again and every movement can be drawn. The pages of the Next router only carry the titles for the first load. Old addresses resolve through `lib/app-data/pages.ts`. All screens use the current frame or the sign-in and onboarding layout.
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
- [x] 11. Old addresses, states, phones, accessibility, performance. The earlier interface is removed
- [ ] 12. Journeys and browser tests moved to the new interface with the same assertions; full checks; owner's guide and design notes; owner's review

Each slice is compared with the prototype in a real browser (also Firefox and 390 px), tested and committed before the next one.

## Verification on 30 December 2026

- Slice 10, Node 26.8.1. `vitest run tests/unit/app- --maxWorkers=2` passed 268 tests in 20 files. TypeScript reported no errors. Local demo on port 43900, Chromium and Firefox, reduced motion. Checked administration at 1440 and 390 px, account at 1440 and 390 px, and the activity tray at 390 px. The axe WCAG A/AA and best-practice scans returned no violations and the document widths fit. These scans do not cover a screen reader. The capture process exited 143 after writing all ten results.
- A Chromium check delayed a real sponsor wallet response and switched the browser session to a participant. A simulated discovery 401 forced revalidation. The participant's wallet stayed visible after the earlier response arrived. The first test harness closed its route prematurely. Repeating with a persistent route completed. No real wallet or external chain used.
- Slice 11. Removed the temporary router fallback. Tested old workspace addresses, delayed navigation, keyboard help and search, notification failure and retry, private draft upload, commitment and withdrawal. The original account journey caught an unhandled rejection on a skipped view transition. After the navigation fix, administration and invitation completed with motion enabled.
- On mobile, moving focus between stages called `scrollIntoView` on the tab strip and scrolled the document during a click. The original PostgreSQL run failed and three targeted repeats reproduced it. After scrolling only the tab strip horizontally, `playwright test --project=mobile --repeat-each=3 competitive-agreement` passed three times with the original click and an explicit removal assertion.
- In Chromium the 14 role and page combinations checked at 320, 375, 390, 768, 820, 901, 1024, 1200 and 1440 px fit after adjusting administrator navigation. On the locked landing page, the initial comparison picked up hover and scroll restoration. With the pointer and scroll position matched after the page settled, the before and after screenshots had zero changed pixels at 390 and 1440 px. No application selector matched. The landing page, artwork and styles had no changes against `app-before-redesign`.
- `npm run build` in an isolated tracked-file copy compiled and produced the route table with 103 kB of shared first-load JavaScript. The process for the last build reported exit 143 after printing the table. The emitted production build served the following browser tests. With the disposable PostgreSQL browser fixture, `playwright test --reporter=list --trace off` passed 10 checks across desktop and mobile, skipping the two JSON-only historical record cases. The private agreement check compares the downloaded manifest bytes and the participation terms before and after withdrawal.
- The same broad Playwright run with isolated JSON storage passed 10 checks and skipped the two PostgreSQL-only private agreement cases. The two configurations cover different assertions. No historical pilot writes were enabled.
- Slice 11 finished, on Node 26.8.1 with production builds and the data of the demo stack. The browser checks ran on several builds of this step. After the last corrections, the roles in both browsers, the corrected pages, the unit suite, types and lint ran again on the final one.
  - **Removed:** 40 files that only the earlier interface used: 37 screens and parts, its style sheet, its task templates and their test. `selectors.ts` is now called `participants.ts`. Every rule that a removed test covered was traced to a test of the current code, or got a new one.
  - **One failed request:** each request of 17 pages was broken alone. When the deliveries failed, the agreement page said "Nobody delivered anything", the files on Objections were "being loaded" for ever, and the writing page called possible checks impossible. Now each says what is missing and offers "Try again". What still changes in such a case is a more general sentence that is also true.
  - **Numbers in an objection:** the table on Objections said that 40 and 66 were not in a file with the line `Library,40,66`, because it read them as one number with a decimal comma. Tables and JSON are now searched value by value. A file that cannot be searched gets no column, and in a narrow place the table says where it looked.
  - **States:** with the server broken, away, slow or the session ended, every page explains itself. A busy button takes no second press and keeps the keyboard's place.
  - **Roles:** every kind of agreement opened for every kind of person, 24 of 24 in Chromium and in Firefox. Private agreements stay private for visitors and administrators.
  - **Old addresses, history, focus and keyboard:** 22 of 22 in both browsers.
  - **Sizes:** nothing overflows between 320 and 1920 px, at 200% zoom or on a phone held sideways. 15 pages were looked at on a tablet in Firefox. There, lists of choices lost their last letter, because Firefox leaves the word spacing out when it measures them.
  - **Accessibility:** axe found nothing on 18 pages with everything unfolded, nor in 11 opened windows. No text was too faint on the 7 pages that were measured. This does not replace a test with a screen reader.
  - **Speed** on a simulated slow phone: 187 to 254 kB of code for a visitor's first page and 244 to 313 kB signed in, first paint after 0.6 s, largest content after 2.1 to 3.3 s. The largest jump of a layout is 0.036.
  - **Tests:** the whole unit suite passed 912 tests in 80 files and skipped 323 in 18 files, because no service database was given. Type check and lint passed. The landing page and its styles have no changes against `app-before-redesign`.
  - **Left for step 12:** a browser test for a single failed request, and the agreement page's real actions from taking a place to the payout.
- Slice 12 in progress. Updated the [owner tour](VECTOR_OWNER_TESTING_GUIDE.md) and [design notes](DESIGN_SYSTEM.md). The real account journey initially expected a registration link where the agreement provides a button. The served CLI then refused the sample CSV because the agreement specified only the ID. The sponsor now adds a numeric score column with the editor. A diagnostic run with the screenshots and administration omitted verified the two accounts, external CLI, automatic local payment, sponsor download, wallet replacement, cancellation, password reset and revocation.
- The first `vitest run --maxWorkers=2` had 919 passes, one failure and 323 skips. The session endpoint now reports reviewer eligibility. The exact session assertion for a new user now requires `reviews: false`. No permissions were changed. `tsc --noEmit` passed.
- `npm run lint` passed. The new landing return test passed four runs with `playwright test --repeat-each=2 landing-return` in Chromium on the desktop and mobile profiles. It compares screenshots within one browser session after reduced motion, font loading and scroll positioning.
- Reran the entire unit suite with Node 26.8.1 and the corrected session assertion. `vitest run --maxWorkers=2` passed 920 tests across 80 files, skipped 323 tests across 18 files and reported zero failures. No service database URL was provided to that run.
- The first preview stopped after seeding. A fresh `node scripts/competitive-local.mjs --demo` with the pinned local sandbox produced all ten example agreements. The sponsor's Workspace, Explore and Money views passed 12 width and automated axe checks in Chromium and Firefox at 1440 and 390 px with reduced motion. These are local fixture accounts and local test funds. The captures show [Workspace](screenshots/product-experience/workspace-1440.png), [Workspace on a phone](screenshots/product-experience/workspace-390.png), [Explore](screenshots/product-experience/explore-1440.png) and [Money](screenshots/product-experience/settlements-1440.png).
- One full account run stopped with status 143. Another reported a 390 px overflow on the funding screen during resize. The failure screenshot had already settled to 390 px. The capture helper now waits two animation frames for the diagram to react to a resize and checks the same width bound before running axe. It reports both widths on failure. Targeted ESLint passed on the helper and landing test.
- Slice 12, the real actions, finished on 30 December 2026 with Node 26.8.1. The four long scripts (`competitive-work`, `-acceptance`, `-browser`, `-upgrade`) use the new interface. On the production build of `af5418d`, on this computer with PostgreSQL, Anvil, the worker, the attestor and the Docker sandbox:
  - `competitive-local.mjs --browser-check` passed as a whole: the marketplace, concurrency, policies and MCP checks, the pages, the five journeys (work, participation, checks, follow-up, payments), new accounts, wallet replacement, recovery and administration.
  - `--upgrade-check` passed: 9 tasks of the earlier release migrated, no row lost, and its 8 agreements finished by their own rules on their own escrow.
  - `--scenario-check` passed for all seven scenarios (benchmark, research, design, private, packages, recovery, interruptions) on the build of `7cea24b`. The app differs from it only by two style corrections (`183cf50`, `af5418d`).
  - `vitest run` passed 914 tests in 80 files and skipped 324 in 18 files, because no services were given to that run. The chain suites also ran against PostgreSQL: 74 tests in 5 files passed. Lint and types passed. The landing page has no changes against `app-before-redesign`.
- **Faults of the app that these runs found, all corrected:** the other offers could not be declined after a choice; comparing a text beside a project loaded for ever; equal texts were shown as an empty table; the sorting choice had no name on tablets; two shortcut names were misleading; checkboxes and the action beside a reward were too small to tap; the Checks page did not follow a delivery by hand or a repeated check; a long command and the date field reached over the edge of a phone; code could not be scrolled with the keyboard; opened settings closed when the checks were tried; the JSON field moved the page when it was left; the first reviewer was told to wait for a turn that had begun; a stopped check was called "checking now".
- **The occasional "The chain could not be reconciled"** had a cause. When the chain ends before the last block that the worker has read, the server asked for a block that did not exist and hid the error. It now answers `chain-behind`, goes on by itself once the node has caught up, and logs errors on this path. The journey accepts exactly one answer for each of the two cases, decided by the stored cursor.
- `VECTOR_JOURNEY=work,participation,checks,follow-up,payments` runs some of the journeys, and `VECTOR_SCENARIO` some of the scenarios. `--pages-check` runs only the pages of one agreement.
- **Left for step 12:** the tests with services, contracts and Docker, and the guides ([work order](STEP_12_LIGHT_WORK.md)); then the owner's review. A test with a screen reader and with a real wallet extension on a phone was not done.

## Step 12, light work

Verified on 30 December 2026 with Node v26.8.1 on commit `ca87a67` (no changes to `app`, `components`, `lib`, `worker`, `cli`, `contracts`, `db`, or the landing page). Step 12 remains open pending the owner's review.

- **Service-backed unit suites** (`vector-test-pg`, Garage S3 `vector-test-s3`, and QEMU/KVM microVM sandbox `vector-test-sandbox` from `tests/support/s3-server.sh` and `tests/support/sandbox-service.sh`):
  - `npm run test:competitive`: 48 files passed, 573 tests passed, 0 failed, 0 skipped. Coverage: 93.35% statements, 89.88% branches, 94.99% functions, 97.92% lines (thresholds met).
  - `node_modules/.bin/vitest run --maxWorkers=2`: 98 files passed, 1,238 tests passed, 0 failed, 0 skipped.
  - `npm run test:coverage`: 98 files passed, 1,238 tests passed, 0 failed, 0 skipped. Coverage: 87.77% statements, 84.76% branches, 91.12% functions, 94.84% lines (80% limit met).
  - Stopped and removed `vector-test-s3` and `vector-test-sandbox` afterwards.
- **Contracts and registered code:**
  - `PATH="$HOME/.foundry/bin:$PATH" forge test --root contracts`: 10 suites, 90 tests passed, 0 failed, 0 skipped. `contracts/cache` restored with `git checkout -- contracts/cache`.
  - `node scripts/escrow-code.mjs --check`: passed (`lib/competitive/escrow-code.json is current.`).
  - `node scripts/evaluator-digest.mjs --check`: passed (`evaluator package current: 56e86001bc845a9308be13bbfdc4b063e312eeb3e9c1400a6f504ab14e20cd66`).
  - `npm audit --omit=dev --audit-level=high`: exited 0 (no high or critical production vulnerabilities; 1 moderate vulnerability reported in `tar <=8.2.0`).
- **Browser tests:**
  - `npm run build`: exited 0 (`First Load JS shared by all: 103 kB`).
  - `node_modules/.bin/playwright test --reporter=list` (JSON storage): 12 passed, 2 skipped, 0 failed (`tests/e2e/competitive-agreement.spec.ts` skipped on `desktop` and `mobile` because `VECTOR_M2_BROWSER_DATABASE_URL` was unset).
  - Created, migrated (`001` to `034`), and seeded `vector_m2_browser_test` on `vector-test-pg`, then `node_modules/.bin/playwright test --reporter=list` with `VECTOR_M2_BROWSER_DATABASE_URL=postgresql://postgres:disposable@127.0.0.1:55432/vector_m2_browser_test`: 12 passed, 2 skipped, 0 failed (`tests/e2e/workspace.spec.ts` historical JSON pilot draft test skipped on `desktop` and `mobile` under PostgreSQL storage). Together both runs covered all 14 checks.
- **Docker Compose deployment:**
  - `node scripts/compose-verify.mjs` (container sandbox): passed all checks in 16m 9s (`vector-verify-7f0057`), including image builds, chain setup, `/api/ready`, demo seed, CLI and sandboxed worker checks, isolation checks, reviewer-signed and attestor settlements, RPC gateway, Anvil restart, and encrypted backup plus both restores; removed everything afterwards.
  - `node scripts/compose-verify.mjs --microvm --reuse-images` (QEMU/KVM virtual machine sandbox, reusing the built images): passed all checks in 5m 32s (`vector-verify-ff8e8f`), including converting the sandbox image, running repository tests in a microVM, confirming no Docker socket in the sandbox container, and both restores; removed everything afterwards.
- **Lint, types, landing check, and guides:**
  - `npm run lint && npm run typecheck`: passed (exit 0).
  - Landing files (`app/page.tsx`, `components/landing`, `components/vector/landing`, `app/landing.css`, `app/vector.css`, `app/vector-tokens.css`, `app/marketing.css`) have zero changes against `app-before-redesign`.
  - Updated [DEPLOYMENT.md](DEPLOYMENT.md), [VECTOR_OWNER_TESTING_GUIDE.md](VECTOR_OWNER_TESTING_GUIDE.md), [VECTOR_COMPETITIVE_API.md](VECTOR_COMPETITIVE_API.md), and [CLAUDE.md](../CLAUDE.md); added [UX_ARCHITECTURE.md](UX_ARCHITECTURE.md) and [RELEASE_ACCEPTANCE.md](RELEASE_ACCEPTANCE.md).
