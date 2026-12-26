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

## DR-08 One sandbox interface, two boundaries, one service that starts them
- Decision: `lib/sandbox` defines a sandbox as "start from a pinned image, run commands one at a time, throw it away". Behind it is either a QEMU/KVM
  virtual machine per check or a hardened container. A separate service (`worker/sandbox.ts`) starts them for the worker over a local socket. That
  service has no network, no database access and no secrets, and accepts only pinned images and limits up to the committed ones.
- Why a service: the worker holds the database password and used to hold the Docker socket, which is root on the host. Now taking over the worker gives
  sandboxes but not the host, and escaping a sandbox gives neither the database nor the chain.
- Why QEMU's `microvm`: it is in the distribution's packages, needs `/dev/kvm` but no root, and the device model is small. Firecracker has the same
  needs plus its own image, network and jailer tooling. gVisor needs root on the host and a Docker configuration change. Managed providers cost money and would
  receive sponsors' private code.
- Why containers stay the default: ordinary cloud instances offer no KVM (on EC2 it takes a bare-metal instance or one with nested virtualization). Each
  evidence record names the boundary that was used, so nobody has to guess.
- With virtual machines nothing reaches Docker while checks run. The operator converts the images once, beforehand (`scripts/sandbox-images.sh`).
- Nothing inside a sandbox decides about a result. The worker holds the signing key, the boundary measures the time, and the exit code is read from outside.
  A test harness inside, running as the same user as the submission, could be killed by it, which turned a failure into an unresolved result.
- Measured on the development machine (Linux 7.2, 2 CPUs and 2 GiB per sandbox, Node image, 2026-12-24):

  | | Container | Virtual machine |
  |---|---|---|
  | Ready for the first command | 0.63 to 0.70 s | 0.91 to 0.97 s |
  | Starting a command | 114 to 127 ms | 15 to 20 ms |
  | Removing it | 490 to 630 ms | 1 ms |
  | One billion loop steps in Node | 26.9 s | 27.2 s |
  | Copying 25 MiB in | 0.18 to 0.21 s | 0.27 to 0.28 s |
  | Vetting and testing a Go module, whole check | 25 s | 28 s |
  | Extra memory per sandbox | little | 192 MiB for the guest, plus QEMU |

  Both suites that attack the sandbox (33 tests) take 89 s in virtual machines and 114 s in containers, because a check starts many commands.
- Found while building it: without a PCI bus the `microvm` machine type loses disk interrupts under load, and a read then hangs. `pcie=on` fixed it (0 of 8
  runs hung, against 4 to 6 of 8).
- What it does not do: a virtual machine protects this host, not a secret inside the machine. Hidden tests that share a machine with submitted code can be read by
  it (DR-07). It is also not absolute: a flaw in KVM, QEMU or the processor could still let code out.

## DR-09 A task's checks run on the original repository before it can be committed
- Problem: a check that cannot work, or that already passes, was found only after funding, when neither side could change it.
- Decision: the sponsor runs a setup check on the draft. The worker evaluates the same criteria with the same code and sandbox as for submissions, on the
  repository as attached, and runs each scorer on its example. `commitDraft()` requires a finished check whose digest covers the criteria that run commands,
  their files, the repository, the packages and the images. Editing the brief does not need another run.
- Refused: a check that cannot run, a missing program, packages that share a folder with the repository, a scorer that rejects its own example, and a
  first-valid task whose every check already passes.
- Only pointed out, because only the sponsor can tell: a missing package or script (the work may be to add it), a limit that was reached, checks that already
  pass while something else decides, a protected path that does not exist, and a `package.json` or `Makefile` that decides what a command does but is not protected.
- The agreement seals the result (`setupCheck`), so participants see which checks fail today and what the original scores.
- Bounds: two at a time and forty a day for an account, three attempts if workers stop, and two hours for all checks of one submission. Setup checks run in
  a loop of their own, so a sponsor cannot hold up the evaluation of submissions.
- Not done: running a sponsor's reference solution, which would show that the checks can be passed. Few sponsors have one, and asking for it adds a step to every task.

## DR-10 A participant can replace their submission, if the agreement says how often
- Problem: one submission, final at the first attempt. A small mistake lost the slot, and a sponsor could not say what was missing.
- Decision: `participation.maxRevisions` (1 to 10, default 1) is committed with the agreement. A participant still has one slot and one entry. The entry can
  hold several numbered submissions, each with its own files, evidence, time and assessments. None is ever changed or deleted.
- Only the latest one counts: it alone can be selected, assessed, corrected, retried or disputed. It counts from its own time. Keeping the first time would
  let somebody reserve an early place with empty work.
- A new one is accepted only before the submission deadline, and only when the previous one has been checked. This keeps the queue short.
- With first-valid selection, a submission that already meets every requirement cannot be replaced, because that would give up its place.
- Replacing is explicit. The request names the submission that it replaces, so two agents on one account cannot overwrite each other's work unknowingly. Sending the
  same work again is still safe.
- The sponsor can ask for changes once per submission, while the participant can still submit again. Only that participant, the sponsor and the reviewers read the
  request. The committed terms say that a sponsor may do this, because it can favour one participant.
- Policy set `vector-mvp-provisional@4`, `per-task-participation-terms@3`. Agreements under @1 to @3 stay at one submission.
- Accepted risk: every attempt tells a participant whether hidden checks passed, and what a hidden scorer measured. With ten attempts somebody can tune work to a hidden
  test. The composer says so, and the sponsor sets the number.
- Not done: changes after the deadline. In an open competition they would be unfair to the others. Tasks that one person does at a time work the same way (DR-11).

## DR-11 Three ways to take part: several at once, first come, or chosen from proposals
- Problem: every task was an open competition. For most work that wastes everybody's time except the winner's, and long work had no place that could be kept.
- Decision: `participation.mode` is committed with the agreement. `open` is the earlier behaviour and the default. With `claim`, whoever comes first has the task alone.
  With `assigned`, people send private proposals and the sponsor chooses one. Agreements without a mode are open.
- One at a time means one slot and first-valid selection. There is nothing to rank or choose from, so other combinations are refused before commitment.
- A place has a length, and `maxHoldMinutes` says how far the participant may extend it in total. Each extension counts from now and never passes the
  submission deadline. A lapsed place cannot be revived. An interrupted agent finds its place, its directory and its uploads again and continues.
- The place becomes free when the time ends without a submission, or when a submission failed and none may follow, or none followed within one reservation
  length. Work that is being checked, that has no result, or that waits for the sponsor's judgment keeps its place, because that delay is not the participant's.
- After a failure the time to replace the work starts when its checks are done, and a later judgment never extends it. Only a new accepted submission takes the task back.
- Once somebody else has the task, nobody before them can replace their failed submission, whoever had it first. Their evidence stays on record.
- Against squatting: a claim task must limit how often one account may claim it. An account has one place, whatever number of credentials it uses.
- A proposal accepts the exact agreement (its hash). Its author and the sponsor can read it, nobody else. An account can send three for each task, one at a time. The
  sponsor sees the author's name and what this platform has recorded: tasks submitted to, tasks won, places that lapsed. It is a count, not a score.
- Only a person signed in as the sponsor can choose. An agent credential cannot. The other proposals stay open, so the sponsor can choose again if the first person stops.
- The database enforces the number of places, the length, and that an assigned place has an accepted proposal.
- Not done: bids with a price (the reward is in escrow before anybody proposes), and paying for partial work.
- Known limit: an accepted result is still paid only after the submission deadline and the review periods. Phase 4 decides whether tasks with one participant can close earlier.

## DR-12 A new task can start from accepted work
- Problem: after payment the work left Vector. Continuing it meant downloading, assembling and uploading it again, and nobody could tell whether it was still the same work.
- Decision: the sponsor of a paid task can start a new draft from the winning submission. Vector assembles the repository with the accepted changes, keeps large files
  as they are stored, and attaches the documents. The sponsor writes the new task like any other. Nothing changes in the earlier one.
- Paid means recorded on the chain, for exactly the result that was frozen. Until then the request is refused (`not-paid`), because the winner has not been paid for it.
- The link is proved, not claimed. The new agreement seals `continues`: the earlier task, its agreement hash, the submission, and the digests of the materials that are
  still exactly the accepted work. If the sponsor exchanges a file, that file is no longer named.
- Participants see a note beside those materials, where they may see the materials. The earlier task's title is not sealed or shown, because it may be private.
- Only one earlier task, and only by its own sponsor. Hidden check material is never carried over. The sponsor attaches it again if the new task needs it.
- Not done: tasks that wait for each other, or that fund themselves when an earlier one ends. That would commit money to work nobody has seen yet.

## DR-13 An established outcome stands when nobody responds
- Problem: a winner established by automatic checks went unpaid when both reviewers stayed silent, and every task needed two reviewers. Silence always favoured the sponsor.
- Decision: a new policy set (`vector-mvp-provisional@4`) and contract (`vector-competition-escrow/4`). The rules record the outcome when the challenge window has closed. A separate
  process, the evaluation attestor, signs it and announces it on chain. After 48 hours anyone can send the payment. A reviewer can still settle at once in between.
- The attestor also sends the payment, so that somebody without ether can be paid. This adds no authority: anybody may send the same transaction.
- Reviewers are optional where automatic checks decide everything. The agreement then says that nobody can overrule a result, and a contested result is checked once more.
- Silence accepts work only with one participant at a time, only if every automatic check passed, and not if a claimed task has criteria for a person. It never picks a winner among several.
- With one participant at a time, the sponsor and the attestor together can pay before the deadline.
- **The attestor is a new trusted authority, not a trustless mechanism.** `VECTOR_SETTLEMENT_DESIGN.md` states what it can do, what a stolen key could do, and what stays unfair.
  It works only on local chains until the owner agrees. A deployment without it still works, and then every task needs two reviewers.
- Agreements under earlier policy sets keep their terms, their contract and their refund rules.
- Rejected: bonds, automatic awards among several entries, instant payment by one key. The design document has the reasons.

## DR-14 Open tasks can be read without an account, if the operator allows it
- Problem: nobody could judge whether Vector had work for them before asking for an invitation.
- Decision: `VECTOR_PUBLIC_BROWSING=enabled` opens the list of tasks, one open task and the list of available checks. A visitor sees the brief, the terms and the names of
  the materials. Files, the manifest, who takes part and what they delivered need an account.
- It is off unless set, so that an update never publishes tasks written for a closed group. The composer tells sponsors who can read their text.
- A visitor never causes a chain request: only what the worker recorded is shown. Requests are limited per address, and for all visitors together.
- Creating an account still needs an invitation. Opening that is a separate decision.

## DR-15 One list of what waits for an account
- Problem: whoever had to act next, and until when, had to be worked out from three lists and a page for each task. The Workspace guessed it from the stage, and was sometimes wrong.
- Decision: the server computes one list for all roles, with the same functions that decide what the task page and the actions allow. Browser, CLI and MCP show the same list.
- It is computed when asked for. Nothing is stored, so it cannot be out of step with the records, and a deadline that passes needs no job.
- It says who loses when nothing happens, because on this platform silence has consequences. Something that is possible but that nobody waits for is kept apart.
- It never asks the chain, so it is as recent as the worker's last look (15 seconds by default).
- Notifications stay as the record of what happened. Email and webhooks are not part of this: they need a mail provider or outgoing requests to addresses that users choose.

## DR-16 A deployment brings everything an agent needs to connect
- Problem: an agent needed a checkout of Vector, or a package that its operator had built and passed on. MCP worked only as a local program. The instructions were a download without an address.
- Decision: the deployment itself serves the MCP server (`/api/mcp`), a guide for agents (`/skill.md`), the CLI package (`/downloads/vector-cli.tgz`) and the API reference. No registry and no other service is involved.
- MCP over HTTP is a second way to the same routes, not a second API. Each tool call runs the REST handler with the caller's credential, so there is one place for permissions and limits. The code is shared with the
  local program.
- It is stateless, as the protocol has been since 2026-07-28. Clients of earlier versions open with `initialize` and are served without a session.
- Only an external credential is accepted. A browser session is not, so a web page cannot act for somebody who is signed in.
- What other people wrote is marked in every answer that contains it (`notice`), in MCP and in the CLI. This lowers the risk that an agent follows a hostile task text. It cannot remove it, so the guide also says to
  keep secrets away from task work.
- Not done: signing in with OAuth. It needs an authorization server and consent screens, and the clients in use can send a header. Clients that cannot are told so.
- Not done: publishing the package to a registry. That needs the owner's account.

## DR-17 A wallet can be replaced, for later agreements only
- Problem: whoever lost a wallet had to start over with a new account, without their record. Somebody who only wanted to change it had to do the same.
- Decision: an account can put another wallet in the place of the one it uses. Nothing that exists changes. Every agreement keeps the addresses it was made with, in the escrow contract and in the database, and still
  pays them and needs their signatures.
- If the old and the new wallet both sign, the new one counts at once.
- If the old one is lost, the account's password confirms the change, and it counts after 48 hours. The owner gets an email at once. Until then the account cannot make new agreements, because the old wallet may be lost and
  the new one may be a thief's. The change can be cancelled, and setting a new password by email cancels it.
- What this risks: somebody who has the password and hides the email for 48 hours can direct later rewards to their own wallet. Rewards of work that has already begun stay out of reach.
- An address that one account has used never belongs to another, because old agreements still pay it.
- The database enforces the waiting time, the order of changes and the wallet of each new reservation, not only the application.
- Rejected: approval by an administrator, because it would let operators redirect rewards.
- This changes the owner's decision of 2026-12-23 (permanent linking), which the transformation mandate reopened. `OWNER_DECISION_MEMO.md` lists it for confirmation.

## DR-18 The operator decides whether anybody can sign up
- Problem: production forced invitations. Opening sign-up would have exposed code that loads every account for each page and writes one shared row for each attempt.
- Decision: `VECTOR_SIGN_UP=open|invitation`. The default in production stays `invitation`, as the owner decided. `open` in production needs email delivery, because each new account confirms its address, and a trusted
  proxy, because sign-up is limited per address (30 in 15 minutes and 100 a day).
- An account whose address is not confirmed can do nothing but confirm it. The link ends after an hour and can be sent again.
- What every page and every visitor without an account causes now reads and writes only its own rows: sessions, limits, recovery and confirmation. With 10,000 accounts a page load costs 1 to 3 ms, before 338 ms.
- Anybody can ask for a recovery email for any address. There is no limit per address, because a stranger could use it up and keep the owner out. Instead nothing is sent while a link that was just sent still works: for five minutes,
  and after five emails in a day for an hour. The owner always has a link that works.
- Emails wait in their own table, and the worker sends them. A slow mail server holds up nobody. Links travel only over an encrypted connection, except to a mail server on the same machine.
- Remains: creating an account and changing a profile still load all accounts, and an installation takes at most 10,000.

## DR-19 A reviewer answers with a yes or a no, and a no means a new agreement
- Problem: named reviewers are part of the committed terms, so nobody can be exchanged afterwards. A reviewer who was not available could only stay silent, and the sponsor had to type everything again.
- Decision: a reviewer reads the whole agreement, then accepts, or declines with a reason that only the sponsor sees. After a no, the task cannot open. The sponsor copies its terms, inputs and materials into a new draft without
  that reviewer, and the old task is cancelled at once. A reviewer who declined can still accept until then.
- The committed terms never change, so what the other reviewer accepted stays what they accepted. They are asked again for the new agreement.
- Everybody in an agreement can read it and its files for as long as it exists, without asking the chain: whoever held a place, the sponsor, and the reviewers. An agent credential only acts for a participant.
- Sponsors see a participant's name and record (submitted to, won) with a proposal. It is counted from this deployment's own records, and there is no rating.

## DR-20 After a restore, the chain keeps what the database lost
- Problem: the chain does not go back with the database. An attestor that wakes up with older records finds payments and announcements that it does not know, takes them for the work of a thief, and cancels them. The rightful winner
  would then depend on somebody deciding again within the time that is left.
- Decision: a restore is noted in the database, with the time whose records are missing. An outcome that was announced in that time is not cancelled automatically, and no different one is recorded over it. The operator is told about each of
  them, and can cancel one by hand.
- The outcome is a document that follows from the records, and the chain holds its fingerprint. If the remaining records still lead to exactly that fingerprint, the outcome is recorded again. If not, the task says that Vector has no record.
- What is known to be wrong is cancelled as before: when the outcome was final before the backup, when a reviewer has decided differently since, or when the announcement came after the first look at the chain.
- What this risks: somebody who stole the attestor's key and announces in exactly the lost time is not stopped automatically. Reviewers can still settle differently, and the operator has the 48 hours.
- Sessions, waiting wallet changes and unfinished uploads end with a restore. Passwords and agent credentials do not, because agents would lose work that is due; their owners are told to check them.
- Rejected: marking everything that is unknown as wrong (it harms the winner), and deciding tasks again after a restore (two decisions for one agreement).

## DR-21 The server tells the people who can repair it what does not work
- Problem: whatever nobody had expected was answered with "try again", and nothing was written down. A stopped worker, an attestor without ether, emails that a mail server refused, or a chain that did not answer were visible to nobody
  until somebody complained.
- Decision: an error that was not meant for the caller goes to the log of that process as one line of JSON, with a random reference. The answer stays general and ends with that reference. Addresses are shortened to their host, because they can
  contain keys and passwords. The same error is written once a minute (`lib/platform/report.ts`).
- Decision: administrators get a page that names every part of the deployment, whether it works, what follows if not, and what to do. It is worked out from the records when somebody looks (`lib/competitive/operations.ts`), so no
  second record can disagree with the first.
- The worker and the attestor write down that they run, about every 15 seconds. `/api/ready` is what a monitor asks. It does not count the attestor, because a marketplace works without one.
- An administrator is no party to tasks: the page names them by ID alone. An agent credential cannot read it.
- Rejected: emails to administrators about problems (the worker sends the emails, and it is the most likely part to be down; a monitor outside the server is the way), and a service for metrics and traces (for one server the page and
  the log answer the questions; the log is JSON, so a deployment that has such a service can collect it).

## DR-22 Records instead of ratings, and names instead of identities
- Problem: before somebody invests work or money, they want to know whom they deal with. Mandate section 13 asks to evaluate agent identities, reputation, reviewer eligibility and abuse.
- Decision, records: a task says what became of the sponsor's other funded tasks (paid, returned because nothing qualified, returned because nobody settled, still open), and a proposal says what its author submitted, won and let lapse.
  Both are counted from what this deployment recorded about the chain and its tasks. Nobody writes them, and no rule or order of results depends on them.
- What a record does not prove: one person with two accounts can pay themselves. That is why there is no score, no ranking and no access by record.
- Decision, agents: the account is the participant and answers for everything. Each agent gets its own credential with a name, scopes, an end date and its own revocation. The place that an agent takes and the work that it delivers keep that
  name, and only the account's owner sees it.
- Rejected: public identities of agents and registries on a chain. Registering costs next to nothing and says nothing about who is behind it, so it would look like a protection without being one.
- Decision, reviewers: only an administrator allows somebody to review. The server refuses a reviewer who sponsors the task or takes part in it, and each task names two different ones. A conflict that no record shows (a friend, an
  employer) stays invisible: reviewers can decline, every ruling carries their name and reason, and administrators can end the grant.
- Decision, abuse: confirmed email addresses, limits per address and per account, exclusive and assigned tasks for sponsors who do not want strangers to fill the places, and places that end when nothing is delivered.

## DR-23 Accepted work stays at hand
- Problem: what a sponsor paid for was only found again by opening the old task.
- Decision: `GET /accepted-work`, the tab "Accepted work" and `vector work accepted` list it across tasks, with its files, the payment and the tasks that continue it. Participants see what they delivered and were paid for.
- Work is accepted when the recorded payment on the chain is the one that the frozen outcome decided, as for follow-up tasks (DR-12). `vector work fetch` downloads the files and compares each with the digest that was judged.
- An agent credential reads only what its account delivered. The newest 100 are listed; older work is reached through the list of tasks.

## DR-24 Delivered work is read in the page, by means that may fail
- Problem: people judge reports and tables here, and read them as raw Markdown and CSV. A formatted view parses what a stranger wrote.
- Decision: the page formats Markdown, CSV and JSON itself, in a Web Worker that is stopped after two seconds, and builds the result from the parsed parts. HTML stays visible as text. Pictures are named and not loaded. Links show their address. If formatting fails or takes too long, the plain text appears, and "Source" is always one click away.
- `marked` splits the Markdown (exact version, no dependencies). Ordinary reports take it milliseconds. 100,000 characters written to stop it take 4.5 seconds and then all of its memory. That is why it has a thread of its own.
- The application font has contextual letter shapes, with which one very long word blocks the browser for many seconds. They are switched off in the application.
- Pictures (PNG, JPEG, WebP) are shown and compared side by side, because nobody can judge a design from a download link. The page reads the size that the file states before the browser decodes it. An SVG can keep a browser busy without end, and a GIF can hold larger pictures than it states, so both stay downloads.
- What is judged is the delivered file. The checks and the evidence never use the formatted view.
- Rejected: a sanitizer for HTML (one mistake runs a stranger's script), and formatting on the server (its time is everybody's).

## DR-25 Everybody may read why, not everybody may read the files
- Problem: a participant can contest that another submission is ahead, but saw only that it is. Showing them the files would give one participant's work to the others.
- Decision: from the challenge window on, a participant whose submission is not ahead reads, for the one that is, how each requirement was decided, by whom and with which reason, and why it was chosen. The files stay with their author, the sponsor and the reviewers. The names of the others stay out.
- So a contest can name a wrong reason, but not a fault that only the files show. The reviewer who rules sees everything. A task that needs more openness has to say so in its terms.
- Applies to agreements since policy set 4. Participants under earlier terms were promised less, and it stays that way.

## DR-06 The modular monolith stays
- One web application, one PostgreSQL, separate workers. No broker or services are added.
