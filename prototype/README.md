# Prototype of the new application

A working model of the proposed interface, second version: the way in, first visit, workspace, open work, writing an agreement, the agreement from its terms to the payout, money, developers and account. It exists to decide on the direction before the application itself changes. Nothing here is part of the product build.

```sh
node_modules/.bin/vite prototype --port 43802      # from the repository root, then open http://127.0.0.1:43802
```

Sign in with `sponsor@`, `participant@` or `reviewer@example.test` and any password, or create an account to see the first visit. The small "Prototype" tab at the right edge changes who looks, shows the loading, empty, unreachable and 48-agreement states, and starts again. The first version is the tag `prototype-v1`.

## What the lines mean

One drawing explains every agreement, in every size. Each hairline is one requirement, each cord one participant. A delivery is a knot, a broken requirement turns coral and ends in a cross, a free place is dotted, and the payout is a mint clasp: always a shape as well as a colour. The knot at the start is drawn from the SHA-256 fingerprint of the agreement's text, so another text gives another knot. While an agreement is being written its lines are dashed.

## What is real, what is not

**Real.** The landing page is the application's own, unchanged. The ten agreements, the deliveries, checks, evidence, notifications, the payout and the agent's session on the Developers page were recorded from a local run of the real application in the night to 30 December 2026 (`record.mjs`; test accounts and test money only). Fingerprints are computed in the browser from the recorded texts. Types, the safe document reader and the agent commands are imported from `lib/`.

**Simulated.** Signing in, the wallet, the agent key, publishing, delivering files and every decision made on these pages. They stay in this browser tab, follow the application's rules (one winner, a written reason, automatic checks that nobody can override) and are sent nowhere. Delivered files are not checked. Time stands still at the moment of the recording. The list of 48 agreements is generated to try the workspace when it is full, and says so.

**Needs a small addition to the API.** "Kind of work" and "pays at least" in Explore are worked out on the page here.

## Where things are

| Part | Where |
|---|---|
| Lines of an agreement: what they show, how they are drawn | `src/lib/course.ts`, `src/ui/cords.tsx`, `src/ui/map.tsx` |
| Knot made from the fingerprint | `src/lib/seal.ts`, `src/ui/seal.tsx` |
| Moving strands on the way in | `src/lib/field.ts`, `src/lib/scenes.ts`, `src/ui/field.tsx` |
| Workspace: what waits, and the board of all agreements | `src/ui/lead.tsx`, `src/ui/board.tsx` |
| The six stages of an agreement | `src/screens/stages/` |
| Writing an agreement | `src/screens/draft.tsx`, `src/ui/paper.tsx` |
| Wording of dates, amounts and next steps | `src/lib/say.ts` |
| Colours, type and spacing | top of `src/styles/base.css` |

Typeface: Instrument Sans (SIL Open Font License, `src/fonts/`). Code and fingerprints use the IBM Plex Mono that the application already bundles.
