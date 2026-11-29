# AssanPay Onboarding Portal — Performance & Data-Fetching Plan (revised)

Cut avoidable latency and network waste across the portal without changing the backend contract. This revision is based on a code audit of the current FE and BE. It removes items that are already built, drops items that would regress behaviour, and orders the rest so the safest changes with the best payoff come first.

**Constraints:** local changes only (no push). Base UI shadcn only. Tailwind v4 syntax. No builds unless explicitly approved (see Phase 0).

---

## Status at a glance (updated 2026-11-29)

| Phase | Status | Notes |
| :--- | :--- | :--- |
| 0 — Setup and baseline | ✅ Done (except bundle report) | Browser baseline captured with Chrome DevTools MCP. Bundle report needs build approval |
| 1 — Cache bugs | ✅ Done, browser-verified | 1 check outstanding: sub-merchant draft refresh (needs OK to upload a test file) |
| 2 — Small targeted wins | ✅ Done, each verified before/after | — |
| 3 — Network efficiency | ⏳ Not started | 3.1 downgraded by the baseline (search sends a single request) |
| 4 — Hover data preloading | ⏳ Not started | Confirmed worthwhile: uncached merchant tabs skeleton for 450–550ms |
| 5 — Bundle | ⏳ Not started | Measuring the gain needs a build |
| 6 — Same-origin API | ⏳ Needs your decision | Hosting and cookie domain |
| 7 — Backend: slow endpoints | ⏳ Not started (new) | `GET /api/cases/:id` 0.7–1.5s, the biggest single cost when opening a case |
| 8 — Virtualizer reflow | ⏳ Not started (new, low) | 41–74ms forced layout per sort |

**Open decisions for you:**
1. Sort/filter loading state: keep the skeleton (current) or fade the previous rows until the new ones arrive (see Phase 1 notes).
2. OK to create a test sub-merchant draft (uploads a file, may touch Google Drive) to finish the Phase 1 check?
3. OK to run one `vite build` for the bundle report and production timings?
4. Phase 6: serve the API under the frontend's origin?

**Git state:**
- Phases 1 and 2 are committed in `a2a7dad` (2026-11-29 17:48, not pushed): 12 source files, `.mcp.json` (Chrome DevTools MCP, localhost-only browser), and the `package.json` / `bun.lock` dependency bumps that weren't made as part of this plan.
- Later edits to this plan file are uncommitted.

---

## Already in place — do not re-implement

| Item | Where |
| :--- | :--- |
| `defaultPreload: 'intent'`, `defaultPreloadStaleTime: 0`, `scrollRestoration: true` | `src/router.tsx:20-22` |
| Case detail loads case, comments, history, user directory and workflow config in parallel, using the cached workflow type from list data | `src/hooks/use-case-detail-query.ts:148-166` |
| Lazy Recharts | `dashboard.tsx:27`, `dashboard-workload.tsx:32` |
| Lazy workflow builder (XYFlow/Dagre) | Only imported as the route `component`; `codeSplittingOptions` splits it |
| Table contexts split into State, Actions and Meta | `cases-table-context.tsx`, `merchants-table-context.tsx` |
| 300ms search debounce | `data-table-search.tsx`, `cases-table.tsx:76` |
| Config stale times (60s), queues (5m), templates (`Infinity`) | `use-configuration-query.ts`, `use-cases-query.ts` |
| `invalidateQueries` refetches only active queries | TanStack Query default (`refetchType: 'active'`); inactive ones are only marked stale |
| Automatic memoization | React Compiler is on (`vite.config.ts`). Don't add manual `memo`/`useMemo`/`useCallback`. |

---

## Phase 0 — Setup and baseline (before any code change)

1. ~~`bun install`~~ Not needed: dependencies were already installed (an early check misread the folder).
2. Record a baseline in DevTools so every later phase can be compared against it:
   - Network request count and timings for: cold sign-in → dashboard; cases sort-column change; merchant tab switching; alt-tab away and back on a case page; typing a search term.
   - React Profiler trace for a cases table search and for selecting rows.
   - Bundle report (`vite build` with a visualizer). **Needs explicit approval**, since builds are off by default.

### Phase 0 results (2026-11-29)

- **Dependencies:** already installed; no install needed.
- **Typecheck:** `bun run typecheck` passes.
- **Lint:** `bun run lint` fails with 6 errors that predate this plan, all `typescript(no-unnecessary-type-assertion)`:
  - `src/components/ui/chart.tsx:346`, `:352`
  - `src/features/onboarding/merchant-onboarding-form.tsx:1430`
  - `src/features/configuration/workflow-builder/workflow-layout.ts:147` (×2)
  - `src/features/onboarding/resubmission-form.tsx:844`
  
  Later phases must not add to this count. Fixing them is optional and separate.
- **Servers:** FE on `localhost:5173` (IPv6 `::1` only; `127.0.0.1` refuses), BE on `localhost:3000`. These are different origins, so CORS preflights also happen locally.
- **Preflight:** the BE answers `OPTIONS` with 204, `Access-Control-Allow-Origin: http://localhost:5173` and `Access-Control-Max-Age: 86400`, in about 2ms on localhost. Local timing can't show the production cost (one network round trip per new URL), so measure Phase 6 against production in DevTools.
- **Bundle report:** not captured; still waiting on build approval.

### Browser baseline (Chrome DevTools MCP, 2026-11-29, after Phase 1)

Measured on the **dev server** with a debugger attached, so script and render times are inflated (React's dev build; ~445 unbundled module files). Network and backend times are representative of local. Not a true "before" baseline: Phase 1 was already applied.

| Flow | Requests | Timing |
| :--- | :--- | :--- |
| Cold load `/` (session exists) | `auth/refresh`, then 5 in parallel: `unread-count`, `dashboard?range=30d`, `dashboard/workload`, `portal-mids/pending`, `agreements/awaiting-physical` | First API call at ~1.0s (dev module loading). Refresh 174ms. All data by **1.8s**; slowest `dashboard/workload` 613ms |
| All Cases first load (30 of 14,488) | `cases` 473ms, `queues` 467ms (parallel) | — |
| Sort to a new column | 1 × `cases` (347–377ms) | Skeleton; rows at **806–877ms** |
| Sort back to a cached order | none | No skeleton; rows at ~550ms because of a **300–330ms main-thread block** per click (see below) |
| Merchant tab, not yet loaded | 1 per tab: `form` 340–588ms, `limits-mdr` 459ms, `history` 351–357ms. Request starts 60–90ms after click | Skeleton **450–550ms** |
| Merchant tab, already loaded | none | Instant |
| Hover on tab or case row | none (loaders skip preloads) | — |
| Open a case (from All Cases) | `comments`, `history`, `users/directory`, `cases/:id` all at +25ms. `cases/:id` **1.54s**; others 0.6–0.9s | Renderer chunk only starts at **+1.57s**, loads by +2.05s; content at **2.3s** |
| Alt-tab on a case (0.3s or 1s away) | Every return: `cases/:id` (718–891ms) + `unread-count` | Refetch even after 0.3s |
| Type "pharma" in All Cases (120ms/key) | **1** request (debounce works; nothing superseded) | Sent 325ms after the last key, took 665ms; skeleton ~1.0s |

**The 300ms sort block, traced:** ~780ms of profiled CPU is in native `run`, `console.createTask` and `clearTimeout` frames plus `logComponentRender`/`logComponentEffect`, all from React's **development build** (owner stacks and performance tracks, made worse by the attached debugger). App rendering is small: `DataTableRow` ≈ 48ms in total. The part that also happens in production: the virtualizer's `measureElement` forces layout, **41–74ms** per sort. Confirming production numbers needs a production build.

**What this changes in the plan:**
- **2.1 (renderer chunk early)**: confirmed and worth more than expected. It would save ~0.5–0.7s per case open in dev.
- **2.5 (tab-return throttle)**: confirmed. Every return refetches the case, even after 0.3s away.
- **Phase 4 (hover preload for tabs)**: confirmed. Uncached tabs cost a 450–550ms skeleton, and hover currently fetches nothing.
- **3.1 (`AbortSignal`)**: downgraded. Normal typing sends a single request, so there's rarely anything to cancel.
- **New BE item**: `GET /api/cases/:id` takes 0.7–1.5s, the slowest endpoint by far; profile its queries. Secondary: `dashboard/workload` (613ms), `cases` list with search (665ms).
- **New FE item (low)**: virtualizer `measureElement` reflow on sort (41–74ms). Check whether rows re-measure unnecessarily.

---

## Phase 1 — Cache bugs (high value, low risk) — ✅ done 2026-11-29

> Status: all three items implemented. Typecheck passes; lint shows only the 6 baseline errors. Correction to 1.2: the old broad `CONFIGURATION_KEY` invalidation already covered the options key, so it wasn't a live bug; the explicit two-key invalidation keeps it correct once invalidation is narrowed. Also found while doing 1.3: `cancelQueries(MERCHANTS_KEY)` in the priority and terminate mutations was cancelling in-flight detail and picker fetches; now fixed.
>
> **Browser check (Chrome DevTools MCP, 2026-11-29):**
> - Sort to a column not yet loaded: skeleton for about 1s. This is **by design**, not a cache issue. All four tables use `isLoading || (isFetching && isPlaceholderData)`, so the table skeletons whenever the new filters have no cached rows of their own. The earlier claim that old rows would "stay dimmed" was wrong; there is no dimming.
> - Return to an already-loaded sort: cached rows render immediately, no skeleton, with one background refresh. ✅ Before the fix, these rows had been deleted by the sort click.
> - Reopen a merchant after a sort change: its page renders from cache with no loading state. ✅ (Before, its tabs were wiped too.)
> - Priority change (test merchant "FE Dup Test mvp0nc75", Normal → High → Normal, reverted): badge updates within 60ms through `MERCHANTS_LIST_KEY`; `PATCH …/priority` 200; one active-list refresh; detail queries for the off-screen merchant not refetched. ✅
> - No app console errors.
> - Not checked: the sub-merchant draft refresh (it uploads a file and may touch Google Drive; needs your OK).
>
> **Open UX decision:** for sort/filter changes, keep the skeleton (current design), or show the previous rows dimmed (`opacity-60` + `aria-busy`, as the dashboard already does) until the new rows arrive. Not changed.

### 1.1 Stop wiping caches on sort-column change
- Delete `queryClient.removeQueries(...)` in `handleSort` in all three tables:
  - `src/features/cases/cases-table-context.tsx:167`
  - `src/features/merchants/merchants-table-context.tsx:197`
  - `src/features/ep-sub-merchants/ep-merchants-table.tsx:379`
- Why: wiping the cache throws away lists the user has already loaded, so returning to a previous sort reloads it. (The table shows a skeleton for a not-yet-loaded sort either way; see the browser check above.) Worse, `MERCHANTS_KEY = ['merchants']` prefixes the merchant **detail** and **options** keys, so today every sort change also throws away all cached merchant tabs and the merchant picker.

### 1.2 Fix sub-merchant options going stale
- `useCreateSubMerchantDraftMutation` and `useUpdateSubMerchantDraftMutation` must invalidate **both** `SUB_MERCHANT_DRAFTS_KEY` and `SUB_MERCHANT_OPTIONS_KEY`.
- Why: the BE builds `/api/configuration/sub-merchants` from the drafts table, and the case documents-review renderer (`documents-review-renderer.tsx:294`) reads those options. Any narrowing of invalidation (Phase 3) must keep this link.

### 1.3 Separate list keys from detail keys (merchants)
- Introduce `MERCHANTS_LIST_KEY = ['merchants', 'list']` and build `merchantsInfiniteKey(filters)` from it, matching what users already does (`['users', 'list', filters]`).
- Point list-only operations at `MERCHANTS_LIST_KEY`: `updateMerchantInMerchantLists`, `cancelQueries`/`getQueriesData` in the optimistic mutations.
- Keep broad `MERCHANTS_KEY` invalidations where details really must refresh too (terminate, permanent delete, Drive files).

---

## Phase 2 — Small targeted wins (low risk) — ✅ done 2026-11-29

> Status: all five implemented, each measured in the browser before and after (dev server, Chrome DevTools MCP). Typecheck passes; lint shows only the 6 baseline errors; no new console errors.
>
> | Item | Before | After |
> | :--- | :--- | :--- |
> | 2.1 Renderer chunk | Starts at 1357ms, after the case request ends | Starts at 63–74ms, alongside the requests. Local total unchanged (cached chunk loads in ms); the saving applies when the chunk isn't cached yet (~480ms in the baseline) |
> | 2.2 Bell prefetch | List request 75ms **after** click; loading state ~720ms | Request 263ms **before** click (on hover); loading state ~70ms; still 1 request |
> | 2.3 Scroll reset | New page opened at 543px (previous page's scroll) | New page opens at 0; back navigation restores 543px |
> | 2.4 Shell subscription | `AppLayout` rendered 13× for two URL-only sort toggles | 0×. Titles, breadcrumbs, hidden page shell and pending marker re-verified on case, merchant, list and dashboard pages |
> | 2.5 Tab-return throttle (5s) | Case refetched after 0.3s, 1s and 6s away | 0.3s: nothing. 1s: unread count only (stream reconnect). 6s: case refetched (unchanged) |
>
> Files: `use-case-detail-query.ts`, `_app.cases.$caseId.tsx`, `notification-bell.tsx`, `router.tsx`, `_app.tsx`, `notifications-sse.ts`, `notifications-provider.tsx`.

### 2.1 Start the case renderer chunk earlier
- In `loadCaseDetailPage`, call `preloadQueueRenderer(knownWorkflowType)` as soon as `cachedCaseWorkflowType` resolves, before awaiting the case detail. Keep the existing post-response call for direct links.
- As built: `loadCaseDetailPage` takes an `onCachedWorkflowType` callback, and the route passes `preloadQueueRenderer` (keeps the hook free of the renderer registry).

### 2.2 Prefetch notifications from the bell
- On `pointerenter`/`focus` of the bell trigger, `prefetchInfiniteQuery(notificationsInfiniteQueryOptions(<default filter>))`. The 30s stale time dedupes repeats.

### 2.3 Reset the real scroll container
- Add `scrollToTopSelectors: ['#main-content']` to the router. `<main>` is the scroll container and the window never scrolls.
- Verify in the browser that back-navigation still restores position. If it doesn't, add element scroll restoration for `#main-content`.

### 2.4 Narrow the app-shell router subscription
- Replace `useRouterState({ select: s => s.matches })` in `src/routes/_app.tsx:71` with a selector that returns only the derived fields: `title`, `subtitle`, `hidePageShell`, `fitViewport`, `showsPendingFallback`, `caseId`, `merchantId`. Use `structuralSharing: true` or return primitives.
- Expected gain is small (the compiler already memoizes the prop-less children), but it stops `AppLayout` re-rendering on every search, filter or sort URL change.

### 2.5 Throttle the tab-return sync by how long the tab was hidden
- In `NotificationsProvider.syncVisibleTab`, record when the tab hides. On return, force-invalidate case detail, history and lists only if it was hidden for more than ~5s. Always keep the `refetchQueries({ type: 'active', stale: true })` part.
- As built: the SSE client records the hide time (a client created in a hidden tab counts as hidden from the start) and passes `hiddenForMs` to `onVisible`; the provider compares it with `CASE_REFRESH_AFTER_HIDDEN_MS = 5_000`. Not changed: the unread-count refresh when the stream reconnects.
- Use hidden time, not freshness: SSE pauses the moment the tab hides, so time away is what decides whether events were missed.

---

## Phase 3 — Network efficiency (mechanical, broad) — ⏳ not started

### 3.1 Forward `AbortSignal` into every read (downgraded)
- Baseline: typing a search sends **one** request (the 300ms debounce works), so there's rarely an in-flight request to cancel. Still cheap to do, but lowest priority in this phase.
- Add an optional `{ signal }` argument to each GET fetcher in `src/apis/*.ts` and pass it to axios (`apiClient.get(url, { params, signal })`).
- Wrap every query function: `queryFn: ({ signal }) => fetchX({ signal })`. Don't pass fetchers directly once they take arguments, or the whole query context gets passed as the first argument.
- Check the 401 refresh interceptor: the retried request reuses `originalRequest`, signal included, which is the correct behaviour. A refresh shared across requests must not be aborted by one cancelled caller.
- Honest scope: this frees client connections and skips parsing. It does **not** stop backend work unless Hono handlers check `c.req.raw.signal` (optional BE follow-up for the cases and merchants list endpoints).

### 3.2 Targeted invalidation and stale-time tweaks
- The payment-method, payout-method, merchant-portal and email-recipient update endpoints return the saved value, so use `setQueryData` on the exact key and drop the broad `CONFIGURATION_KEY` invalidation. Merchant portal already sets the data and then invalidates everything; remove the redundant invalidation.
- Email sending mode: invalidate only `EMAIL_SENDING_MODE_KEY`. Agreements: only `AGREEMENT_DRAFTS_KEY`. Sub-merchants: both keys (see 1.2). Queue SLA: keep `QUEUES_KEY`, and narrow the configuration part to the keys that hold SLA data.
- Raise the user directory stale time from 30s to 5m (`USERS_KEY` invalidations still refresh it on user changes).
- Leave EP sub-merchants at `staleTime: 0`: that's deliberate (`use-ep-sub-merchants-query.ts:39`), and cached rows show instantly anyway.
- Note: this mostly cuts request counts. Stale time doesn't change perceived speed, because cached data always renders immediately.

---

## Phase 4 — Hover data preloading (behaviour change, measure against Phase 0) — ⏳ not started

Baseline: an uncached merchant tab skeletons for 450–550ms; hover fetches nothing today.

Opt in per route rather than globally. Every loader returns early on preload today, and that stays the default.

| Destination | Hover data preload | Notes |
| :--- | :--- | :--- |
| Merchant detail tabs (overview, form, limits, history) | **On** | Change `loadMerchantSection` to start a non-awaited `prefetchQuery` on preload. Single-merchant queries are cheap. |
| Configuration pages | **On** | Remove the `if (preload) return` guard. Small, rarely changing payloads. |
| Email template tabs | **On** | `Infinity` stale time, so it only ever fetches once. |
| Sidebar → dashboard, All Cases, Merchants, Users | **Off** | Heavy lists on 100k+ rows. A pointer sweep down the sidebar would fire them all. |
| Case / merchant table rows | **Off (unchanged)** | Keep the loader guard. **Don't** add `preload={false}`: it would also stop the route chunk preloading. |

- Keep the default preload delay (50ms) unless Phase 0 measurements show noise; then try 80–100ms.

---

## Phase 5 — Bundle — ⏳ not started

### 5.1 Lazy-load the calendar (`react-day-picker`)
- Wrap `Calendar` in a `lazy()` import, rendered inside the popover content with a sized Suspense fallback. Three call sites:
  - `src/features/onboarding/merchant-onboarding-form.tsx:38` (highest value: public cold load, often mobile)
  - `src/features/onboarding/resubmission-form.tsx:30`
  - `src/features/dashboard/dashboard-filter-bar.tsx:6`

### 5.2 Preconnect to the API origin
- Only if the frontend and API origins differ. Add `{ rel: 'preconnect', href: API_BASE_URL }` to the root `head` links.
- **No `crossOrigin` attribute** (or `use-credentials`). Axios sends `withCredentials`, so an `anonymous` preconnect (the font pattern) opens a connection the requests can't reuse.

---

## Phase 6 — Infrastructure decision: serve the API same-origin (biggest latency win) — ⏳ needs your decision

- Every request sends `Authorization: Bearer`, so every request triggers a CORS preflight. The BE sets `maxAge: 86400`, but Chrome caps that at 2h, and the preflight cache is keyed per **full URL including the query string**. Every new search term, cursor, filter combination or case ID costs an extra round trip.
- Option: route `/api/*` on the frontend's origin to the separately hosted backend (Cloudflare route or Worker proxy). All preflights disappear, and cookies become same-site.
- Needs an owner decision on hosting and the cookie domain. It can be discussed in parallel with Phases 1–5.

---

## Phase 7 — Backend: slow endpoints (new, from the baseline) — ⏳ not started

- **`GET /api/cases/:id`**: 0.7–1.5s per call in the baseline, the slowest endpoint by far. It blocks the case page (content waits for it) and every tab-return refresh after more than 5s away. Profile its DB queries in the BE (`onboarding-portal-assanpay-BE`, `src/modules/cases/`): count the queries per request, look for sequential awaits that could run in parallel, and check indexes on the lookups. The test DB can be used.
- Secondary: `GET /api/dashboard/workload` (613ms), `GET /api/cases` with a search term (665ms vs ~350–470ms without).
- Verify: time each endpoint before and after, with the same case and filters.

---

## Phase 8 — Virtualizer reflow on sort (new, low) — ⏳ not started

- The trace shows `@tanstack/react-virtual`'s `measureElement` forcing layout for 41–74ms on each sort change, a cost that also exists in production. Check whether rows are re-measured unnecessarily (e.g. a new ref callback on every render, or measuring rows whose height can't change). Fix only if a production build confirms it matters.

---

## Dropped from the original plan

| Original item | Reason |
| :--- | :--- |
| Loaders + `retryOnMount: false` on resubmit / set-password token routes | These routes are rendered on the server with no Query SSR integration (no dehydration). A loader would fetch on the Worker and again on the client, bringing back the double request the earlier fix removed. |
| "Fix onboarding SSR hydration mismatch" | No mismatch identified. Draft restore already runs in an effect. Reopen only with a reproduction. |
| `preload={false}` on table rows | Regression: loses the route chunk preload. The loader guard already blocks data. |
| `Intl.DateTimeFormat` in table cells | Negligible cost with virtualization. The output differs from the `MMM dd, yyyy h:mm a` format (extra comma), so it would be a visual change. |
| Adding `refetchType: 'active'` | Already the default. |
| Lazy workflow builder and charts | Already lazy. |
| EP sub-merchants stale time 0 → 15–30s | Contradicts a deliberate choice, with no visible gain. |

---

## Verification

1. `bun run typecheck` and `bun run lint` after each phase. Lint must stay at the 6 baseline errors.
2. Measure each change in the browser before and after (Chrome DevTools MCP), as done for Phases 1 and 2. Measurement scripts used so far live in the session scratchpad, which may be cleared, so recreate them if needed.
3. Checks:
   - ✅ Returning to an already-loaded sort shows cached rows with no skeleton, and merchant tabs stay cached after a sort change.
   - ⏳ A new sub-merchant draft appears in the case documents-review dropdown right away (needs your OK).
   - ✅ Alt-tab under 5s makes no case refetch; over 5s makes one.
   - ⏳ Hovering a merchant tab or config link fetches its data; hovering a table row fetches only the JS chunk (Phase 4).
   - ⏳ The date picker downloads `react-day-picker` only when opened (Phase 5).
