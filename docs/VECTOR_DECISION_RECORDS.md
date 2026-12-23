# Vector decision records

Decisions made during the work-first transformation. Earlier owner decisions stay in `OWNER_DECISION_MEMO.md`.

## DR-01 Bytes live in a content-addressed object store
- Context: VG-03. Files up to hundreds of MiB must be uploaded, resumed, verified and backed up.
- Decision: objects are keyed by SHA-256 behind one small interface with two drivers: a directory (local and single-host) and any
  S3-compatible service. PostgreSQL keeps references, sizes and authorization. Access is always decided by the task or submission that
  references an object. A digest alone never grants access and an unknown digest is not distinguishable from a forbidden one.
- Uploads use one protocol: create a session with the size and SHA-256, append chunks at an offset, complete. An interrupted client asks for the offset.
- Rejected: presigned browser-to-S3 uploads (a second protocol, and none for the directory driver); tus plus multipart together; IPFS (confidentiality, deletion).
- Consequence: bytes pass through the web process as a stream, never buffered whole. Inline text inputs up to 1 MiB stay in PostgreSQL unchanged.

## DR-02 A repository is an uncompressed, canonical tar plus an index
- Decision: a snapshot is normalised on arrival to a deterministic tar (sorted regular files, fixed owner and time, executable bit kept) and an
  index of path, size, mode, SHA-256 and byte offset. The tree digest is the hash of the index. Links, devices, unsafe paths and `.git` are refused or dropped.
- Why: one object per snapshot, any file readable by byte range without unpacking, and the same tree always has the same digest.

## DR-03 Private repositories arrive as snapshots, not credentials
- Decision: sponsors attach a public GitHub commit, or upload a snapshot packed by `vector repo pack` from a local clone. Only the chosen commit's
  files are included, never history. Vector stores no repository credential.
- Why: it supports private code today and leaves no credential to leak or revoke. A GitHub App can be added later as a third source, and needs owner registration.

## DR-04 Repository work is delivered as a change set
- Decision: a deliverable is the full content of every added or modified file plus the list of deleted paths, bound to the base tree digest. Diffs are
  derived for reading. A rename is a deletion and an addition.
- Why: it applies exactly or not at all, handles binary files, and lets the sponsor prove that what they merge is what was evaluated. Textual patches cannot.
- A pull request or commit is a *source* for a change set. Its URL and head commit are recorded as provenance.

## DR-05 New terms mean a new manifest schema
- Decision: work context and new deliverable kinds appear only in manifest schema 5. Schemas 1 to 4, their evaluators and funded agreements are untouched.

## DR-07 Repository checks run committed commands in named, pinned environments
- Decision: three methods. `repository-tests@1` runs commands that must succeed. `program-output@1` compares printed output outside the sandbox.
  `score@1` runs the sponsor's scorer in a second sandbox. The operator offers environments by name; the agreement seals the image digest.
- Why three: tests are what projects already have, but code written to deceive them shares their sandbox. The other two keep the answer or the
  scorer away from submitted code, so a sponsor can choose the stronger check where it matters. The interface says so when a sponsor picks tests.
- No network, ever. Packages come as committed archives, so a check gives the same result later. This costs the sponsor an extra step.
- Exceeding a committed limit is the submission's failure. A missing image, a changed file or a broken scorer is not: the result stays unresolved.
  When a scorer breaks, it runs again on an example output the sponsor committed, which tells a broken scorer from output that broke it.
- A submission must not be able to turn its own failure into the platform's. The process that keeps a sandbox open runs as another user, so submitted
  code cannot end it; committed tests replace whatever a delivery puts in their place; files that do not fit count against the delivery only if it added to them.
- Every check goes through one `Launcher` function, so isolation can change without changing what a check means.

## DR-06 The modular monolith stays
- One web application, one PostgreSQL, separate workers. No broker or services are added.
