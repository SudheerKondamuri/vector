# UX architecture

The application runs inside one Next.js route group (`app/(app)/layout.tsx`). A client router in [route.tsx](../components/app/route.tsx) swaps screens with `history.pushState` and `replaceState` so the header, keyboard palette, notification tray, and agreement cords stay mounted across visits.

## Routes and access

The server enforces every permission on `/api/marketplace/v2/*` and `/api/pilot/*`. Client routing in [pages.ts](../lib/app-data/pages.ts) keeps people away from empty refusals: signed-out visitors are sent to `/auth/sign-in` (except visitor-readable pages when `VECTOR_PUBLIC_BROWSING=enabled`), and unverified accounts are sent to `/auth/verify`.

| Route | Purpose | Who sees it |
|---|---|---|
| `/` | Accepted public landing page (locked, outside the app layout) | Everybody |
| `/auth/sign-in`, `register`, `verify`, `recover`, `reset` | Sign in, invite or open sign-up, email confirmation, password reset | Signed-out visitors; unverified accounts on `verify` and `reset` |
| `/onboarding`, `/onboarding/give\|take\|agent\|review` | Optional first-run setup by intent; dismissed state stays per account in this browser | Signed-in verified accounts |
| `/workspace` | Waiting actions, agreement board with cords, stage/date sorting, search | Signed-in verified accounts |
| `/activity` | Opens `/workspace` with the **What happened** notification tray open | Signed-in verified accounts |
| `/explore` | Search, filter, sort, and inspect open funded agreements | Signed-in verified accounts; visitors if `browsing` is enabled |
| `/agreements/new` | Sponsor draft editor (deliverables, schedule, files, checks, reviewers, reward, commit) | Signed-in verified accounts |
| `/agreements/:id`, `/agreements/:id/:stage` | Draft editor while a draft for its sponsor; otherwise the six-stage agreement page | Parties to the agreement; visitors for open funded tasks if `browsing` is enabled |
| `/settlements` | Money flow diagram, accepted work downloads, and transaction ledger | Signed-in verified accounts |
| `/developers` | Recorded session replay, API keys (`#keys`), MCP/REST/CLI tables, `/skill.md`, replay commands, live check adapters | Signed-in verified accounts; visitors if `browsing` is enabled |
| `/settings` | Account profile, wallet link and replacement, network setup, key summary, password link, sign-out | Signed-in verified accounts |
| `/settings/administration` | Live service health, reviewer grants/revocations, and invitations | Administrators (`isAdmin`) only; others see the missing-page screen |

[next.config.mjs](../next.config.mjs) sets `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and a production `Content-Security-Policy` on all routes. It defines no redirects.

## The six stages of an agreement

Each committed agreement opens on `/agreements/:id/:stage` (with optional `?entry=` for a delivery; keys `1` to `6` switch stages and `J`/`K` cycle deliveries):

1. **`terms` (Terms):** sealed brief, requirements, in-browser seal verification, sponsor funding/reviewer-acceptance flow, reviewer accept/decline, and participant place reservation or offer.
2. **`work` (Work):** open proposals, active place/revision submission (browser upload or CLI commands), starter files/repository, and submitted deliveries.
3. **`checks` (Checks):** automated and human requirement status, logs, provenance, offline replay command and evidence JSON export, change requests, retries on stopped checks, and reviewer verification corrections.
4. **`decision` (Decision):** human-criteria assessment table, side-by-side / overlay / in-use design comparison, winner nomination or automatic standings, and decision history.
5. **`objections` (Objections):** challenge filing, sponsor counterargument, side-by-side claims with traced numbers, and reviewer ruling or automatic re-run summary.
6. **`payout` (Payout):** step-by-step settlement timeline, signing and execution actions, timeout refund, accepted work download, follow-up/copy actions, and on-chain receipt ledger.

## Old addresses that still work

Legacy Next routes in [arena](../app/arena/page.tsx), [agents](../app/agents/page.tsx), and [escrows](../app/escrows/page.tsx), plus `oldAddress` in [pages.ts](../lib/app-data/pages.ts), map old bookmarks and email links:

- `/arena` → `/explore` (or `/agreements/new` when `?create=1`)
- `/agents` → `/developers`; `/escrows` → `/settlements`; `/agreements` → `/workspace`
- `/explore?task=ID` → `/agreements/ID`
- `/workspace?verify=TOKEN` → `/auth/verify?token=TOKEN`; `?reset=TOKEN` → `/auth/reset?token=TOKEN`; `?invite=TOKEN` (+ optional `&task=ID`/`&appointment=ID`) → `/auth/register?token=TOKEN` (+ `&next=/agreements/ID`)
- `/workspace?task=ID` or `?appointment=ID` with `&tab=task|proposals|evidence|review|settlement` → `/agreements/ID/terms|work|checks|decision|payout` (with `view=compose&step=reviewers` → `/agreements/ID?step=reviewers`)
- `/workspace?create=1` or `?view=compose` → `/agreements/new` (keeping `?step=reviewers` if present)
- `/workspace?view=profile` or `view=settings` → `/settings` (or `/developers#keys` with `#credentials`)
- `/workspace?view=administration` → `/settings/administration`; `?view=accepted` → `/settlements`; `?view=guide` → `/onboarding`; `?view=notifications` → `/activity`; `?view=tasks` → `/workspace`

Further notes: [TRANSFORMATION_PROGRESS.md](TRANSFORMATION_PROGRESS.md), [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md).
