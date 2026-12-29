# Prototype of the new application

A working model of the proposed interface: sign-in, first visit, workspace, open work, agreement, evidence, objection and payout. It exists to decide on the direction before the application itself changes. Nothing here is part of the product build.

```sh
node_modules/.bin/vite prototype      # from the repository root, then open http://127.0.0.1:43800
```

Sign in with `sponsor@`, `participant@` or `reviewer@example.test` and any password, or create an account to see the first visit. The small "Prototype" tab at the right edge changes who looks and shows the loading, empty and unreachable states.

**What is real.** The landing page is the application's own, unchanged. The ten tasks, the deliveries, the checks, the evidence, the notifications and the payout were recorded from a local run of the real application on 29 December 2026 (`record.mjs`, test accounts and test money only). Types, the safe document reader and the agent commands are imported from `lib/`.

**What is simulated.** Signing in, the wallet, the agent key, publishing and every decision made on these pages. They stay in this browser tab, follow the same rules as the application (one winner, a written reason, automatic checks that nobody can override) and are sent nowhere. Time stands still at the moment of the recording. Long tables were recorded only from their beginning.

| Part | Where |
|---|---|
| Course of a task, one line for everybody who takes part | `src/lib/course.ts`, `src/ui/lines.tsx` |
| Stream behind sign-in and first visit | `src/ui/stream.tsx` |
| Findings tied to the place in the work | `src/ui/evidence.tsx` |
| Colours, type and spacing | top of `src/styles.css` |

Typeface: Instrument Sans (SIL Open Font License, `src/fonts/`). Code and fingerprints use the IBM Plex Mono that the application already bundles.
