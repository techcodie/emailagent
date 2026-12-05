# The app (ui/)

The app the owner and their team use in the browser and on their phones. Preact and TSX, bundled by
esbuild into `dist/ui` and served by the same server at `/`. No CDN, no web fonts, nothing from
other sites (the server's CSP is `default-src 'self'`).

- Build: `npm run build:ui` (`node ui/build.mjs`; `--out <dir>` and `--check` for tests).
- Typecheck: `npm run typecheck` checks `ui/tsconfig.json` too.
- Look at it: `npm start`, then open the address it prints.

## Where things are

| Folder | What |
|---|---|
| `app/` | `routes.ts` (every page, by the contract's `UiRoute`), `router.tsx` (setup, sign-in and role rules), `Shell.tsx` (sidebar, top bar, tab bar, banners, shortcuts) |
| `components/` | The shared pieces. Import from `components/index.js`. |
| `lib/` | `api.ts` (typed calls), `session.ts`, `router.ts`, `format.ts`, `hooks.ts`, `theme.ts`, `colour.ts`, `push.ts` |
| `pages/` | One file per page. Bigger pages keep their parts in a folder of the same name (`pages/inbox/`). |
| `styles/` | `tokens.css` (all colours, sizes, motion), `base.css`, `components.css` |
| `sw.ts` | Service worker: app shell offline, push notifications without a payload |

## How to build a page

- A page is `export default function Page({ params })`. Start with `<PageHeader>`; the top bar
  already shows the page title from `routes.ts`.
- Load data with `useApi('GET /api/...', { params, query })`; call actions with
  `api('POST /api/...', { params, body })`. Both are checked against `src/api/contract.ts`. Show
  `error.message` from `ApiError` as it is: the server writes it in plain words.
- One main action can go in the top bar with `usePageAction(<Button variant="primary">…</Button>, [deps])`.
- Show actions by role with `useCan('approver')` (the server checks again).
- Every list needs an empty state that says what to do next: `<EmptyState title="…" actions={…}>`.
- After an action, confirm with `useToast().good('Saved')`. Ask first with `<ConfirmDialog>` when it
  sends, stops or deletes something; use its `note` option when a note is required.
- Dates: `formatDateTime`, `formatRelative`; numbers: `formatNumber` (1,23,456), `formatPercent`.
- Incoming email text is untrusted: render it as text (`{text}`), never as HTML. HTML goes only
  into `<IframePreview>` (a sandboxed frame).
- Page shortcuts: `useHotkeys({ j: next, k: previous })`. Global ones (`g h`, `g i`, `/`, `?`) live in
  the shell. `/` focuses a `TextField` with `search`.

## Words

Use the glossary: "Waiting for your OK", "Can be emailed", "Kept only (no consent)",
"Do not email", "weekly email", "group", "checks", "Connect to Claude". British spelling, short
sentences, no technical words outside the email-account form.
