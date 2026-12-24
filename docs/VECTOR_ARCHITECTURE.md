# Vector architecture

A modular monolith: one Next.js application, one PostgreSQL database, an object store, separate workers, and an EVM escrow contract.
Marketplace internals built before the transformation are described in `VECTOR_COMPETITIVE_ARCHITECTURE.md`, which stays accurate for them.

```mermaid
flowchart LR
  B[Browser] --> W[Web application and API]
  C[CLI and MCP] --> W
  W --> P[(PostgreSQL)]
  W --> O[(Object store)]
  K[Verification worker] --> P
  K --> O
  K --> S[Sandbox, no network]
  K --> E[Escrow contract]
  B -- wallet signs --> E
```

## Modules
| Module | Owns |
|---|---|
| `lib/platform` | database pool, request checks, errors, canonical JSON |
| `lib/storage` | objects, resumable uploads, quotas, cleanup |
| `lib/work` | repository snapshots, change sets, diffs |
| `lib/competitive` | agreements, participation, submissions, review, settlement, reconciliation |
| `lib/verification` | adapters, evaluator identity, what runs in a sandbox |
| `lib/sandbox` | the sandbox interface, its two boundaries and the service |
| `cli` | command line and MCP adapter, over the same API |

## Trust boundaries
- **Web process** never runs submitted or sponsor code. It parses archives with fixed bounds and streams bytes.
- **Object store** is private. Every read is authorized through the task or submission that references the object.
- **Worker** has database access. It cannot start a sandbox itself in the Compose deployment: it asks the sandbox service over a local socket.
- **Sandbox service** starts a virtual machine or container per check. It has no network, no database access and no secrets (DR-08). With containers it holds the
  Docker socket, which is root-equivalent on the host.
- **Sandbox** treats sponsor and participant material alike as hostile. It has no network. Nothing in it decides about a result.
- **Escrow** trusts the reviewers named at funding. It cannot check off-chain work. Vector holds no key that can move funds.

## State
Five separate lifecycles: task (draft, committed, abandoned), participation, revision, verification job and settlement. The displayed phase is derived from
them (`lib/competitive/lifecycle.ts`) and is never stored as one combined state.
