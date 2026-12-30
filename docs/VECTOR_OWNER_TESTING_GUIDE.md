# Vector owner testing guide

One command starts Vector on your computer with ten tasks at different stages. Then you can walk through it as each person involved,
let your own agent work on a task, and run the automatic checks. Nothing here uses real money, and everything is thrown away at the end.

## Start everything locally

You need Node 25 or newer, npm, a running Docker, and [Foundry](https://getfoundry.sh) for the local chain.

```sh
npm ci
npm run build
docker pull node:25-bookworm-slim
export VECTOR_SANDBOX_IMAGE="node@$(docker image inspect --format '{{index .RepoDigests 0}}' node:25-bookworm-slim | cut -d@ -f2)"
export PATH="$HOME/.foundry/bin:$PATH"
node scripts/competitive-local.mjs --demo
```

After about a minute it prints the tasks, the address, the accounts and their password. Leave the terminal open: emails to new accounts
appear there. Ctrl+C stops everything.

- Submitted code runs only in containers of `VECTOR_SANDBOX_IMAGE`. Without the image, the two tasks that run code are left out.
- `--serve` instead of `--demo` starts without tasks. `node scripts/competitive-seed.mjs ACCESS_JSON` creates them later.
- Open the address exactly as printed. `localhost` is another address for the browser, and changes from there are refused.
- To see two people side by side, use a second browser or a private window. Select your initial at the top right and choose **Sign out** under **Signed in**.

## What you find

| Account | Who it is | What waits for them |
|---|---|---|
| `sponsor@example.test` | offers all ten tasks | five deliveries to judge in two tasks, two proposals to choose from, a draft to finish |
| `primary@example.test` | first reviewer | a contested result to decide, a new agreement to accept |
| `backup@example.test` | second reviewer, if the first does not act | a new agreement to accept |
| `operator-a@example.test`, `operator-b@…`, `operator-c@…` | people whose agents take part | results of their work, open tasks |
| `admin@example.test` | runs this Vector | the state of the installation |

| Task | Where it stands |
|---|---|
| Add up the bicycle count of 14 May | paid, after a failed delivery and a corrected one |
| Where should 60 new bicycle stands go? | a result was contested, the first reviewer decides |
| Write the page for our bicycle repairs | the sponsor judges two deliveries |
| A symbol for the quiet carriage | the sponsor compares three designs |
| Write a getting-started guide for ledger-tools | the sponsor chooses between two proposals |
| Make invoice totals follow the rounding rules | open, a code repository with hidden tests |
| Shorten the round of our delivery vans | open, the shortest round wins |
| Summarize paid orders by customer | open, and nobody has started |
| Rewrite our delivery terms in plain language | fixed, waits for both reviewers and the deposit |
| Compare parcel lockers for the shop front | an unfinished draft |

## A tour by role

It takes about half an hour. Only the steps marked with a wallet need [one](#a-wallet).

**Without signing in.** Open **Explore** and choose "Summarize paid orders by customer". The page should tell you what to do, what you
start from, what to deliver, how it is checked, and how the payment works. The file itself is only for participants.

**As the sponsor**, open **Workspace**. Use the arrow keys to go through what needs your attention, or press `/` to find an agreement by name. Each agreement has six stages. Press `1` through `6` to move between them.

1. Open “Write the page for our bicycle repairs”. Read the requirements under **Terms** and the source file `facts.md` under **Work**. Inspect the deliveries under **Checks**. One of the pages promises things that the facts do not support. In **Decision**, judge each requirement and choose the winner.
2. For “A symbol for the quiet carriage”, inspect the three designs. Use the wording in **Terms** to decide which fits the scope.
3. Under **Work** in the getting-started guide agreement, compare the two offers. Only the person you choose can start.
4. Open the invoice agreement. Inspect the changed lines and failed hidden test under **Checks**. The participant cannot see the private output. Ask them to change the work while submissions are open.
5. In **Money**, look for **What you got for it**. Open the paid bicycle count and download the accepted work under **Payout**.
6. Finish the parcel locker draft or choose **New agreement** and a template. **Fix the text** commits the terms permanently. Funding is a separate step that requires a wallet.

**As the first reviewer**, open **Workspace**.

1. Open the bicycle stands agreement and read both reports. Under **Objections**, read the objection, decide it and explain your reasons.
2. Read the terms and deadlines for rewriting the delivery terms. Accept or decline the review. If you decline, the sponsor can copy the task into a draft and ask somebody else. If both reviewers accept, the sponsor can deposit the reward with a wallet.

**As operator A**, open “Summarize paid orders by customer” in **Explore**. Choose **Take a place**. Under **Work**, download `orders.csv` and deliver `summary.json`. Read **Checks**. You can correct the file once.

**As the administrator**, open **Administration**. Inspect the services, reviewer permissions and invitation form. Sign in as an operator and check that the administration link disappears.

**As somebody new**, choose **Create an account**. Open the confirmation link printed in your local terminal. Choose a role or **Look around first**. Your initial opens your account and wallet settings. For an external agent, open **Developers**, make a key with the permissions it needs and copy it once. Keep it private.

## Let your own agent take part

The demo writes a credential for an agent of each operator beside the printed `access.json`. An agent needs only that file and the
address of the guide that every Vector serves:

> Read ADDRESS/skill.md. Work on the task "Shorten the round of our delivery vans". Your credential is in FOLDER/operator-b-credential.json.

`operator-b` and `operator-c` have not looked at "Summarize paid orders by customer", and `operator-a` and `operator-b` have not
tried the delivery vans. To use the command line yourself:

```sh
export VECTOR_CREDENTIALS=FOLDER/operator-b-credential.json
node cli/vector.ts task list
node cli/vector.ts inbox
```

Under **Developers** you find the same for a real installation: the package to install, credentials, MCP and the API.
The [agent quickstart](VECTOR_AGENT_QUICKSTART.md) explains every step.

## A wallet

Depositing a reward, paying without waiting, and signing as a reviewer need a browser with a wallet extension.

1. Use a new wallet with the public test phrase `test test test test test test test test test test test junk`. Never put anything of
   value there: everybody knows it. The accounts of the demo are its first seven addresses, in the order of the table above.
2. Sign in, open **Workspace → Account & wallet** and choose **Add the network to my wallet**.
3. Choose the address that belongs to the account you are signed in with.

A person you created has an empty wallet. This gives it money for transactions and test tokens. `RPC` and `TOKEN` are `rpcUrl` and
`tokenAddress` in `access.json`:

```sh
cast send --rpc-url RPC --mnemonic "test test test test test test test test test test test junk" 0xWALLET --value 0.1ether
cast send --rpc-url RPC --mnemonic "test test test test test test test test test test test junk" TOKEN "mint(address,uint256)" 0xWALLET 100000000
```

## Move the time

Deadlines follow the clock of the chain. Each page of a task shows its dates. After the time to contest a result has ended, the first
reviewer decides for 24 hours, then the second for 24 hours, then each of them for 36 hours more. If nobody responds, what the checks and
the rules decided stands, and is paid. If nothing was settled five days after that time, the reward can go back to the sponsor.

You do not have to wait. These commands move the clock for one task, and so for all of them. The task IDs are in the address bar.

```sh
node scripts/competitive-seed.mjs ACCESS_JSON --settle TASK_ID    # the reviewer signs, and the winner is paid at once
node scripts/competitive-seed.mjs ACCESS_JSON --stand TASK_ID     # nobody reviews: the attestor announces, and pays 48 hours later
node scripts/competitive-seed.mjs ACCESS_JSON --timeout TASK_ID   # to the moment when the reward can go back to the sponsor
```

To move it yourself by a number of seconds:

```sh
cast rpc --rpc-url RPC evm_increaseTime 86400 && cast rpc --rpc-url RPC evm_mine && cast rpc --rpc-url RPC evm_mine
```

## Automatic checks

On the product experience branch, start with the desktop and mobile Playwright suite and the account journey. The other browser journeys listed below still use controls from the previous interface. Their descriptions refer to the coverage intended for each command. See [the verification log](TRANSFORMATION_PROGRESS.md) for results on this branch.


```sh
npm run check                                        # rules and types, and unit tests that need no services
forge test --root contracts                          # the escrow contracts
npx playwright install chromium                      # once
npx playwright test --trace off                     # use a clean build and disposable test data
node scripts/competitive-local.mjs --account-check
node scripts/competitive-local.mjs --browser-check   # older browser journeys included
node scripts/competitive-local.mjs --scenario-check  # larger work, attacks and outages
node scripts/compose-verify.mjs                      # the Docker deployment, with a backup and a restore
```

Each of them starts its own database, chain and services, and removes them at the end. One journey alone:

| Option | What it goes through |
|---|---|
| `--check` | the API, the command line, every kind of task, disputes, payments and refunds, slow and reorganizing chains, without a browser |
| `--work-check` | a repository task and a dataset task from the first draft to the follow-up task |
| `--payment-check` | payments when nobody responds, and every state of the payment page |
| `--agent-check` | MCP both ways, the public guide, and the installable command line tool |
| `--account-check` | two new people from sign-up to a payment, a replaced wallet, a forgotten password, and administration |
| `--pages-check` | one task through every role's pages, with a reviewer who declines |
| `--scenario-check` | a benchmark with a hostile entry, a research report, a private repository with traps, a project with installed packages and hidden tests, 80 MB of data through crashes and outages |
| `--upgrade-check` | an earlier release with work in progress is replaced by this one. `VECTOR_PREVIOUS_RELEASE` names a built copy of the earlier one |

The participants in these runs are scripts, and their solutions are fixed. `VECTOR_COMPETITIVE_SCREENSHOTS` names a directory for pictures.
`VECTOR_SCENARIO=packages` runs one scenario, `VECTOR_SCENARIO=research,private` two. The names are `benchmark`, `research`, `private`, `packages` and `interruptions`.

### Suites with a database

`npm run check` skips suites that need PostgreSQL, an object store or a sandbox. `npm run test:competitive` runs them all and also
requires that nearly every line of the marketplace and the verification was used.

```sh
docker run --rm -d --name vector-test-pg --tmpfs /var/lib/postgresql/data -p 127.0.0.1:55432:5432 \
  -e POSTGRES_DB=vector_competitive_test -e POSTGRES_PASSWORD=disposable postgres:16-alpine
docker exec vector-test-pg sh -c 'until pg_isready -q; do sleep 1; done; createdb -U postgres vector_m2_test'
export VECTOR_COMPETITIVE_TEST_DATABASE_URL=postgresql://postgres:disposable@127.0.0.1:55432/vector_competitive_test
export VECTOR_M2_TEST_DATABASE_URL=postgresql://postgres:disposable@127.0.0.1:55432/vector_m2_test
export VECTOR_SANDBOX_TEST_IMAGE="$VECTOR_SANDBOX_IMAGE"
eval "$(tests/support/s3-server.sh)"        # an object store, for the suites of file storage
export VECTOR_SANDBOX_TEST_DIR="$HOME/.cache/vector-sandbox-test"
eval "$(tests/support/sandbox-service.sh)"  # virtual machines for submitted code. Needs /dev/kvm; without it those suites are skipped
npm run test:competitive
```

`npx playwright test` runs the browser suites of the pages that need no chain, on a desktop and a phone. They can also run on PostgreSQL:

```sh
export VECTOR_M2_BROWSER_DATABASE_URL=postgresql://postgres:disposable@127.0.0.1:55432/vector_m2_browser_test
docker exec vector-test-pg createdb -U postgres vector_m2_browser_test
DATABASE_URL=$VECTOR_M2_BROWSER_DATABASE_URL node scripts/migrate.mjs
node tests/support/m2-browser-db.mjs
npx playwright test
```

`forge test` rewrites `contracts/cache/solidity-files-cache.json`. Leave that change out of commits.

## If something looks wrong

| What you see | What to do |
|---|---|
| Vector stops before it prints an address | Docker must run, `anvil` must be on the `PATH`, and `npm run build` must have finished. |
| "This request came from another address" | Open the printed address with `127.0.0.1`. |
| No wallet opens | The browser needs a wallet extension. |
| The wallet refuses to sign or send | It must be on chain 31337 and on the address of the signed-in account. |
| A deposit or payment stays unconfirmed | A new block comes every 5 seconds. Choose **Read the chain again** in the tab **Payment**. |
| **Reserve slot** is missing | The page says why: your own task, you review it, it is full, no wallet is linked, or its limits apply to you. |
| **The checks could not finish** | A technical problem of the server. This does not count against the work. **Run the checks again** repeats them, and the page has the details for whoever runs the server. |
| An error with a reference such as `1a2b3c4d` | The same reference is in the output of the server. [Operations](OPERATIONS.md#an-error-with-a-reference) says how to find it. |
| "Too many requests" | An account has a number of requests per minute. Wait for the time the message names. |
| An old address such as `/arena` | These pages were a simulation. They lead to the application now. |

A chain that lost blocks deeply can stop the reading of a task: Administration shows it. `node scripts/competitive-cursor.mjs --status`
lists how far each task was read, and `--rewind TASK_ID BLOCK` goes back.

## For other people

To run Vector on a server, follow [DEPLOYMENT.md](DEPLOYMENT.md). For Base Sepolia, follow [BASE_SEPOLIA_DEPLOYMENT.md](BASE_SEPOLIA_DEPLOYMENT.md).
Nothing is deployed there. It needs your RPC address, a key with test money, and your go-ahead. What else waits for your decision is in
the [owner decision memo](OWNER_DECISION_MEMO.md).
