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
  K --> S[Sandbox service, no network]
  K -- reads --> E[Escrow contract]
  T[Attestor, own key] --> P
  T -- announces outcomes --> E
  B -- wallet signs --> E
```

## Modules
| Module | Owns |
|---|---|
| `lib/platform` | database pool, request checks, errors, canonical JSON, the log of unexpected errors (`report.ts`), signs of life of worker and attestor (`heartbeat.ts`) |
| `lib/storage` | objects, resumable uploads, quotas, cleanup |
| `lib/work` | repository snapshots, change sets, diffs, checks on the original repository, follow-up tasks, accepted work (`library.ts`) |
| `lib/competitive` | agreements, participation (`participation`, `proposals`), submissions and revisions, review, settlement, reconciliation |
| `lib/competitive/attestation.ts` | what the attestor signs and what it watches; run by `worker/attestor.ts` |
| `lib/competitive/operations.ts`, `restores.ts` | the state of the deployment for its administrators, and what a restored database may still do (DR-20, DR-21) |
| `lib/app-data` | what the pages request, and the formatted view of delivered text (`reader.ts`, DR-24) |
| `lib/verification` | adapters, evaluator identity, what runs in a sandbox |
| `lib/sandbox` | the sandbox interface, its two boundaries and the service |
| `lib/agents` | what a deployment offers to agents: the MCP server without a transport, its HTTP endpoint (`/api/mcp`), the guide (`/skill.md`) |
| `cli` | command line, and the MCP server over stdio, over the same API |

## Trust boundaries
The [threat model](VECTOR_THREAT_MODEL.md) lists the threats, what stands against each of them, and what remains.

- **Web process** never runs submitted or sponsor code. It parses archives with fixed bounds and streams bytes.
- **Object store** is private. Every read is authorized through the task or submission that references the object.
- **Worker** has database access. It cannot start a sandbox itself in the Compose deployment: it asks the sandbox service over a local socket.
- **Sandbox service** starts a virtual machine or container per check. It has no network, no database access and no secrets (DR-08). With containers it holds the
  Docker socket, which is root-equivalent on the host.
- **Sandbox** treats sponsor and participant material alike as hostile. It has no network. Nothing in it decides about a result.
- **Attestor** holds one key and reads the database. It announces final outcomes, which pay 48 hours later unless somebody objects. It is a trusted authority:
  `VECTOR_SETTLEMENT_DESIGN.md` states what a stolen key could do. Web process, worker and sandboxes cannot read the key.
- **Escrow** trusts the signers named at funding: reviewers, attestor, and the sponsor for payments. It cannot check off-chain work.

## From a submission to the money
```mermaid
sequenceDiagram
  participant A as Participant
  participant V as Vector (web, worker)
  participant T as Attestor
  participant R as Reviewer
  participant E as Escrow
  A->>V: submission
  V->>V: checks, sponsor review, challenge window
  V->>V: outcome final (by the rules, or by a reviewer)
  alt a reviewer acts
    R->>E: signed outcome, pays at once
  else nobody acts
    T->>T: derives the outcome again from the evidence
    T->>E: announces it
    Note over E: 48 hours. A reviewer can still settle, the attestor can cancel
    A->>E: anybody sends the payment
  end
```
Without any outcome in time, anybody can return the reward to the sponsor.

## State
Five separate lifecycles: task (draft, committed, abandoned), participation, revision, verification job and settlement. The displayed phase is derived from
them (`lib/competitive/lifecycle.ts`) and is never stored as one combined state.
