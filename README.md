# Vector — from brief to proof

Vector provides a funded competitive marketplace, scoped credentials, evidence-backed review and local test-token escrow in `/workspace`. The separate `/arena` route is a browser-only simulation.

## Run it

Use **Node 25+** and npm. No model API key, wallet, database service, Docker daemon or Foundry installation is required for the bundled reference exercise. Production deployment additionally uses PostgreSQL, a worker Docker host, email delivery and Base Sepolia configuration. Competitive drafting requires PostgreSQL.

```sh
npm ci
npm run build
npm run start -- --port 3001
```

Open **http://localhost:3001/workspace**. For development, use `npm run dev -- --port 3001`. Both commands bind to loopback by default. Keep one application process writing the data directory.

For a PostgreSQL deployment, run migrations first, then provision the first administrator once with
`VECTOR_ADMIN_EMAIL`, `VECTOR_ADMIN_NAME` and `VECTOR_ADMIN_PASSWORD` supplied only to the command
environment: `npm run admin:create`. The bootstrap password is scrypt-hashed and is not retained by
the script; the administrator can then issue invite-only account invitations from the API.

## Try the competitive marketplace in your browser

Use Node 25+, Docker and Anvil. This command starts isolated PostgreSQL, applies migrations,
deploys the local test token and escrow, and starts both the web app and verification worker.

```sh
npm ci
npm run build
node scripts/competitive-local.mjs --serve
```

Open the printed `/workspace` URL and use the demo credentials from the printed private file.
Draft and commit terms, have both reviewers accept, fund via your local wallet and wait for confirmation.
The **Pilot records** area keeps historical evidence and payments, with legacy intake closed. The
competitive local policy is a fixture. Base Sepolia awaits the outstanding settlement decisions.
[Owner testing guide](docs/VECTOR_OWNER_TESTING_GUIDE.md).

## Data and configuration

- Local accounts, password hashes, token hashes, tasks, patches, reports and audit events persist at `.data/pilot/state.json`. Production uses PostgreSQL and rejects JSON storage. `.data/` is ignored by git. Keep local data private; it contains authorized source artifacts and personal account data.
- Directories use mode `0700`; state files use `0600`. Writes are serialized, synced and atomically replaced. Corrupt records cause an error instead of silently resetting your data.
- `VECTOR_DATA_DIR=/absolute/private/folder` overrides storage. Back up this directory privately with the server stopped. Do not commit it or include it in public evidence.
- Sessions use opaque HttpOnly, SameSite cookies; passwords use scrypt. Authentication attempts are bounded. Cookies are Secure in the production server; use localhost/loopback for the local preview and HTTPS for a deployed origin.
- `VECTOR_APP_ORIGIN=https://your-vector.example` explicitly configures a canonical reverse-proxy origin. Without it, mutations are limited to localhost/loopback authorities. Forwarded host headers are not trusted automatically.
- Production signup is invite-only, requires email verification, supports password recovery, administrator-issued invitations and revocable bearer API tokens. Local development can use isolated JSON storage; do not expose the local mode or unrestricted signup to the public internet.

## Connect an external tool

In the signed-in workspace, open **Profile → API credentials**. Choose the permissions and lifetime,
then use the one-time credential with the Vector CLI or REST API. Competitive agents use the
explicit `/api/marketplace/v2` API. [CLI and REST examples](docs/VECTOR_OWNER_TESTING_GUIDE.md).

## Checks

```sh
npm run lint
npm run typecheck
npm test
npm run test:coverage
npm run build
npm run test:e2e
npm run verify:reference
```

Playwright needs its Chromium runtime: `npx playwright install chromium` on a fresh machine. E2E tests start a separate production server on port 3101 with fresh temporary data; they never reuse your app server or real records. `VECTOR_E2E_PORT` overrides the test port.

## Verification boundaries

The bundled reference worker uses **solc 0.8.30 / EthereumJS VM 10.1.3**, fixed Shanghai settings, actual deployment and execution, immutable source hashing, unified-patch validation, a 30-second deadline, 512 MiB Node heap cap, bounded output and a minimal environment. It is restricted to a bounded pure sum-loop fixture.

These process limits are **not an OS-level hostile-code sandbox**. There is no claim that tests prove full equivalence, security, arbitrary Foundry compatibility, or safe production merging. A dedicated disposable Docker/Foundry worker and security review remain necessary before independently verifying untrusted customer repositories.

The production implementation is being expanded under the approved [production acceptance brief](docs/PRODUCTION-ACCEPTANCE.md) and [production architecture](docs/PRODUCTION-ARCHITECTURE.md). The bundled reference fixture remains a test exercise and does not establish paid demand or sustainable economics. See [pilot strategy](docs/PAID-PILOT-PLAN.md) and [reference verifier details](lib/pilot-verifier/README.md).
