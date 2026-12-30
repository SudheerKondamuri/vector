# Step 12: the remaining light work

This is an order for a coding agent. Step 12 is the last check of the new interface. The real actions, from taking a place to the payout, are done and recorded in [the progress notes](TRANSFORMATION_PROGRESS.md). What is left is to run the tests that need extra services and to update the guides.

## Rules

1. Work only in `/home/omni/Projects/vector/.claude-worktrees/dev`, on the branch `design/product-experience`. Never work in the main checkout. Stop if `git status --short` lists changes at the start: another tool may be working here.
2. Do not push, merge, deploy, rewrite history or use `git stash`. Commit locally with the configured git identity. Commit messages have no "Co-Authored-By", "Generated with" or tool name.
3. Do not weaken, skip or delete a test, an assertion or a coverage limit. Do not change application code (`app`, `components`, `lib`, `worker`, `cli`, `contracts`, `db`).
4. When a test fails, run that one file once more. If it fails again, write down the command, the file, the message and the last 30 lines, and go on with the next task. Do not fix it.
5. Do not touch the landing page, `.env.local`, `contracts/cache`, or anything in `/home/omni/Projects/vector/docs`.
6. The computer has 7.6 GB of memory. Run one task at a time. Never run a build, a stack and a test suite together. Stop only what you started. Leave `magical_kalam`, `vector-local-*` and the servers on ports 41931 and 43900 alone.
7. Write what really happened. A skipped test is not a passed test.

Read `CLAUDE.md` and `AGENTS.md` first.

## Task 1: the unit tests that need services

`npm run check` skips 324 tests, because they need a database, a file store and a sandbox. Everything runs on this computer only.

```sh
cd /home/omni/Projects/vector/.claude-worktrees/dev
docker start vector-test-pg            # if it is missing: docs/VECTOR_OWNER_TESTING_GUIDE.md shows how to create it
. ~/.cache/vector-dev/env.sh
eval "$(tests/support/s3-server.sh)"
eval "$(tests/support/sandbox-service.sh)"
npm run test:competitive               # all competitive suites with the coverage limits
node_modules/.bin/vitest run --maxWorkers=2
npm run test:coverage
docker rm -f vector-test-s3 vector-test-sandbox
```

Write down how many tests passed, failed and were skipped in each run, and the name of every file that still skips tests with the reason.

## Task 2: contracts and registered code

```sh
PATH="$HOME/.foundry/bin:$PATH" forge test --root contracts
node scripts/escrow-code.mjs --check
node scripts/evaluator-digest.mjs --check
npm audit --omit=dev --audit-level=high
git checkout -- contracts/cache        # forge rewrites these files; they are never committed
```

## Task 3: the browser tests

```sh
npm run build
node_modules/.bin/playwright test --reporter=list
docker exec vector-test-pg createdb -U postgres vector_m2_browser_test   # once; "already exists" is fine
export VECTOR_M2_BROWSER_DATABASE_URL=postgresql://postgres:disposable@127.0.0.1:55432/vector_m2_browser_test
node_modules/.bin/playwright test --reporter=list
```

The two runs skip different tests. Together they must cover all of them.

## Task 4: the Docker deployment

```sh
node scripts/compose-verify.mjs
```

It builds the images, checks the whole deployment on a local test chain and removes everything afterwards. It takes long and needs memory, so run nothing else. Do not run `--microvm` unless the first run passed.

## Task 5: the guides

Compare each guide with the running application at `http://127.0.0.1:43900` or, if that is not running, with the screens in `components/app/screens`. Change only what is wrong. Use short, plain sentences.

- `docs/DEPLOYMENT.md` near line 124 and `docs/VECTOR_OWNER_TESTING_GUIDE.md` near line 102 name a page "Account & wallet". Find the present name and way to it, and correct both.
- `docs/VECTOR_COMPETITIVE_API.md`: check that `GET /inbox?lines=1` with its `lines`, and `rules` and `manifestHash` in them, are described. Read `lib/competitive/inbox.ts` and `lib/competitive/http.ts` for the exact answer. Also add the code `chain-behind` of `POST /settlements/:id/reconcile`.
- `CLAUDE.md`, section "Code map": it must name `components/app` and `lib/app-data` as the interface, and no folder that does not exist.
- New `docs/UX_ARCHITECTURE.md`, at most two pages: the routes, what each page is for, who sees what, the six stages of an agreement, and which old addresses still work. Sources: `components/app/route.tsx`, `lib/app-data/pages.ts`, `next.config.mjs` and `docs/TRANSFORMATION_PROGRESS.md`.
- New `docs/RELEASE_ACCEPTANCE.md`: a table with the points of section 12 of `/home/omni/Projects/vector/docs/VECTOR_PRODUCT_TRANSFORMATION_MASTER_PLAN_V2.md`. For each point: done, partly or open, and the evidence with its command and commit. Without evidence a point is open.

Check that every link in a changed file leads to a file that exists.

## At the end

Add a section "Step 12, light work" with the date, the Node version and all results to `docs/TRANSFORMATION_PROGRESS.md`. Commit in two steps: `docs: results of the service, contract, browser and Docker tests` and `docs: guides for the new interface`. Then report to the owner in plain language: what passed, what failed with its message, what was skipped and why. Leave step 12 unticked, because the owner's review is still missing.
