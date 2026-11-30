# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

The migration/build workflow lives in @.claude/rules/setup.md — read it before starting any conversion work. Current batch status and where to resume lives in @.claude/rules/progress.md — read it at the start of every batch (each batch begins a fresh context window).

## What this is

Numera is a South African accounting app. The original single-file vanilla-JS version **Numera.html** (~5900 lines) is frozen at `legacy/` and serves as the **parity oracle**: every converted feature is validated against it, and it is the place to trace legacy logic (`LS` wrapper, `sk()` key suffixing, `ROLES/ACCESS` ACL at 2524, FY validation 2769–2850, COA 4628–4698, export engine ~4175).

The rewrite lives in `apps/` (npm workspaces, started with batch 1):

```
apps/shared/   @numera/shared  — ACL (ROLES/ACCESS/MODS/SECN, accOf/canSec), COA groups/types, ported verbatim from legacy
apps/api/      @numera/api     — Express 5 + TS + pg, Neon Postgres. Raw SQL migrations in migrations/ (numbered, sha256-locked by scripts/migrate.mjs)
apps/web/      @numera/web     — Angular 22 (zoneless, standalone, signals)
```

- Run API: `npm run dev:api` (:8788, tsx watch). Run web: `npm run dev:web` (:4200, `proxy.conf.json` sends /api → 8788). Neon connection string in `apps/api/.env` (gitignored, never echo it).
- Verify: `npm run migrate -w @numera/api` / `npm run seed -w @numera/api`; `npx tsc --noEmit` per package; `npm run build -w @numera/web`.
- Validation contract (setup.md): every feature is exercised in the browser with Playwright before it counts as done. The Playwright MCP plugin may fail to connect — fall back to a direct `playwright` script in the repo root (`npm i --no-save playwright` + `npx playwright install chromium`), delete scripts before committing. Neon latency: DOM reads right after navigation often show the empty state — re-probe or verify via `/api/...`.

### Backend conventions

- Errors are `{error: string}` with status 400/401/403/404/409; 500 never leaks SQL. `requireCan(mod, sec)` is the guard (admin bypasses); every mutation logs via `logEv`.
- pg: DATE columns parse to plain `YYYY-MM-DD` strings (global type parser in `db.ts`, never JS Date); NUMERIC arrives as string — `Number()` at the edges.
- `checkPostingDate(c, companyId, iso, user?)` logs every rejection as 'Posting blocked' (logEv runs on the pool, so the row survives the caller's rollback) — route handlers must pass `req.user`. pool-side reads can't see a tx's uncommitted changes: any post-commit action that re-reads just-updated rows (e.g. the PO released notification) must run after `withTx` resolves. Email helpers for notifications: `sendAndLog` in `mailer.ts` (status → outbox row + logEv); service notifications skip mailto mode verbatim.
- pg gotchas: unquoted SQL aliases are lowercased (`as postedAmt` → `postedamt`) — quote camelCase aliases (`as "postedAmt"`) or the field reads `undefined` (NaN downstream); reserved words like `by` die unquoted too; `nullif($n,'')` on a date column throws 42804 — write `nullif($n::text,'')::date`; a bound param never referenced in the SQL throws 42P18 — trim the params array too; composite FK `ON DELETE SET NULL` nulls ALL FK columns (NOT NULL company_id breaks) — use column-list syntax `SET NULL (col)` (PG15+).
- `financial_years`: `end_date`, aliased as `"end"` in queries; `withHistory()` normalizes dates + parses the jsonb history. Versioned migration files only — never reorder applied ones.
- ACL is `accOf(u)`: overrides replace the whole ACCESS map (wholesale, not merged); no access rows in `user_company_access` = all companies (legacy `userCos` semantics). Gotcha: a truthy empty-object override reads as *no* access — both `/auth/login` and `/auth/me` must return the resolved `access: effAccess(u)` map, and anything that sets a user in the web store must populate `auth.access` (SPA login otherwise disables every route/sidebar link until a full reload).
- Router mounts vary (`app.use('/api', …)` vs `app.use('/api/gl', …)`): gl, settings and auth are prefixed; assets, contracts, service and billing are flat under `/api` (`/api/ctypes`, `/api/contracts`, `/api/escalations`, `/api/assets`, `/api/calls`, `/api/call-types`, `/api/billing/periods`, …). Check `index.ts` before fetching an endpoint — and grep existing routers for a path before reusing it (contracts already owns `/staff`; service staff for selects is `/techs`).
- Email settings: SMTP password AES-256-GCM at rest, never returned — `has_password` boolean only.

### Angular conventions (zoneless!)

- Zoneless change detection: **async assignments to plain properties do not render** — either use signals or call `inject(ChangeDetectorRef).detectChanges()` after the await.
- Strict templates: TS4111 — index signatures (e.g. `Record`s) need bracket access; use `@if/@for` control flow.
- Auth in `core/auth.store.ts` (signals user/access/companies/company/fyName); guards in `core/guards.ts` (`canSecGuard` reads `route.data {mod, sec}`); `deny()` toast + `/dashboard` redirect. Route gating mirrors legacy `canSec`.
- Legacy parity: error strings, tab names (`SECN`), sidebar labels/order, role chips are ported verbatim — when a UI string differs from legacy, that's a bug unless deliberate.

### Batch status

Done: batch 1 (auth, roles, multi-company, settings, COA, GL foundation) on branch `batch-1/auth-gl-foundation`; batch 2 (customers/suppliers/inventory + AR/AP + GL transactions/enquiries + procurement PI/DN) on branch `batch-2/masterdata-ar-ap-gl`; batch 3 (contracts + billing + minimal assets + employees) on branch `batch-3/contracts-billing`; batch 4 (service calls/requests/work orders/WIP/SLA + call types + asset service history + depreciation + inventory part requests/returns) on branch `batch-4/service-workorders`; batch 5 (procurement POs/GRN + asset buy-backs/conversions) on branch `batch-5/procurement-buybacks`; batch 6 (VAT periods + closed-period posting guard + VAT Returns module) on branch `batch-6/vat-periods`; batch 7 (reports/budgets/exports + closing journal + FY totals recompute) on branch `batch-7/reports-budgets-exports`; batch 8 (dashboard KPIs/ratios + customer statements/statement run/outbox + PAYE + tax calendar + GL journal importers) on branch `batch-8/statements-paye-taxcal`; batch 9 (banking module + cashbook batches + customers/suppliers rep tabs) on branch `batch-9/banking-cashbook`; batch 10 (PO released + service notifications through the outbox/mailer + posting-blocked log rows + Tax Computation report + sitypes edit + receipt allocation + period-filtered sub-journal lists) on branch `batch-10/notifications-taxcomp`. Next: legacy localStorage backfill importer (needs own design — no oracle), then update `main` on GitHub (setup.md: only when the whole conversion is done). A Playwright browser pass for batch 10 was skipped (API smoke only) — can run before anything ships. Resume pointers in @.claude/rules/progress.md; full batch table there too.

## Legacy reference (frozen)

Details below apply to `legacy/Numera.html` only — kept for parity tracing; the rewrite uses Postgres FKs instead of localStorage suffixes, Express routes instead of global functions.

- Persistence lived in localStorage (`LS`/`sk()` ~2513), per-company suffix `@<CO_ID>`; module data in `DATA`/`DKEY` (~3208); seeding functions started with `if(CO_BLANK()) return []`.
- Export engine (~4175) built real .pdf/.xlsx byte-by-byte (`zipStore`, `buildXlsx`, hand-rolled PDF writer) — same approach will be used for batch 7 reports.
- The last `<script>` block (~5888) is the boot sequence; `migrateCoaStorage()` (~5877) was the one-time COA renumber (not ported — seeds use post-renumber codes).
- Email modes: simulate/mailto/relay (POST JSON + Bearer to the Node relay, `numera-mail-relay.js` — keep its validation/rate-limit/scrub properties if touched).

## Conventions

- South African context throughout: ZAR formatting, VAT (15%, returns), PAYE, 4-monthly provisional tax, company registration/VAT number formats. Keep new sample data realistic for SA (names, rates, terminology).
- Legacy code style: dense inline functions with short cryptic names — ported verbatim where it matters. New code follows the rules in `.claude/rules/`.
