# Vector application design

Use the [approved prototype](../prototype/) at the local tag `prototype-v2` for layout, typography and motion. The live screens are in [components/app/screens](../components/app/screens). Use [the route map](TRANSFORMATION_PROGRESS.md) to trace each screen to its data.

## Foundations

The landing page has its own artwork, typography and styles. Keep product rules inside `.vector` and document rules under `:root:has(.vector[data-page])`. A client-side visit can leave both stylesheets in the same document. Compare the landing page before entering the application and after returning with Back.

[base.css](../components/app/styles/base.css) defines the tokens. Use Instrument Sans for the application and the monospace face for addresses, fingerprints and commands. Long addresses need a way to read and copy the complete value.

| Purpose | Tokens | Example |
| --- | --- | --- |
| Navigation and workspace | `--v-ground`, `--v-raise`, `--v-text` | The board and its controls |
| Reading and writing | `--v-paper`, `--v-ink`, `--v-rule` | Terms and delivered files |
| Action and selection | `--v-cobalt`, `--v-sky` | Primary action and selected stage |
| Status | `--v-amber`, `--v-coral`, `--v-mint` | Attention, failure and success, each paired with text or a mark |

## Agreements

Each line on the board represents an agreement. Opening it reveals the participants and the requirements checked for each delivery. The six tabs follow the work from Terms through Payout. Keep the drawing and the labels consistent by using [course.ts](../lib/app-data/course.ts). The seal represents the committed manifest. A draft can change until the sponsor fixes the text.

Use the recorded funding and settlement state for all money labels. Fixing terms, approving a wallet action, funding escrow, announcing a result and confirming a payment are separate events. Only show an action when the server permits it. Distinguish an empty list from missing data and give a retry action for failed reads. When one request of a page fails, say nothing that depends on it: no "nobody", no "nothing", and no "is being loaded" that never ends. Say what is missing instead, with "Try again".

## Interaction checks

- Reuse the [shared controls](../components/app/ui/kit.tsx). Give every input an accessible name. During a write the submitting control takes no second press but keeps the keyboard's place, so do not use `disabled` for it. Keep the result or error near it.
- Keep the frame mounted within a session. Close dialogs with Escape and restore focus. Keep text editing safe from page shortcuts. Press `?` for the full list.
- On phones, scroll the stage tabs horizontally as focus moves through the editor. The page must stay under the pointer when a field loses focus. Check the navigation as an administrator, who has an extra destination.
- Test reduced motion and fast consecutive navigation. The requested screen must appear even if the browser skips its transition.
- Inspect 1440, 820 and 390 px widths and check the narrowest layout at 320 px. Check keyboard operation, zoom, long text, loading, errors, an empty workspace and revoked access. Mask credentials, invitations and reset links in captures.
