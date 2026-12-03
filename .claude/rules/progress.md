# Numera conversion progress

State of the setup.md migration. Read this first when resuming work — each batch starts a fresh context window.
Plan of record: `C:\Users\James\.claude\plans\start-converting-the-app-robust-leaf.md`.

## Locked decisions

- Strangler approach: convert feature-by-feature, validate each with Playwright against the frozen oracle `legacy/Numera.html`.
- Stack: Angular 22 (zoneless, signals) + Express 5 + TS + Neon Postgres (raw SQL migrations, no ORM).
- Journals materialize as `journal_lines` rows on posting (legacy derived them at render).
- Fresh start: legacy PBKDF2 hashes not ported; new scrypt auth + DB sessions.
- One branch per batch on GitHub; `main` updates only when the whole conversion is done.

## Batch status

| Batch | Scope | Status |
|---|---|---|
| 1 | auth + roles + multi-company + settings + COA + GL foundation | âœ… done, commit `5d6978e` on `batch-1/auth-gl-foundation` (2026-11-10) |
| 2 | customers/suppliers/inventory + AR/AP + GL transactions & enquiries (glJournalBase â†’ posting-time journal inserts) | âœ… done on `batch-2/masterdata-ar-ap-gl` (2026-11-11) |
| 3 | contracts + billing (+Employees, minimal assets) | âœ… done on `batch-3/contracts-billing` (2026-11-24) |
| 4 | service/work orders (+ inventory parts requests, asset service/dep, svctypes, technicians) | âœ… done on `batch-4/service-workorders` (2026-11-24) |
| 5 | procurement POs + GRN + asset buy-backs/conversions (glBB/glCV) | âœ… done on `batch-5/procurement-buybacks` (2026-11-25) |
| 6 | VAT (vat_periods table + assertPostingDate port of checkPostingDate 2791) | ✅ done on `batch-6/vat-periods` (2026-11-26) |
| 7 | reports/budgets/exports + closing journal + FY totals recompute | ✅ done on `batch-7/reports-budgets-exports` (2026-11-26) |
| 8 | dashboard KPIs/ratios + customer statements + statement run + outbox + PAYE/taxcal + GL journal importers | ✅ done on `batch-8/statements-paye-taxcal` (2026-11-27) |
| 9 | Banking module (accounts/reconciliation/transactions + cashbook batches `cx`, deferred from batch 2) + remaining customers/suppliers rep tabs (listing/registers/age analysis/control recs) | ✅ done on `batch-9/banking-cashbook` (2026-11-30) |
| 10 | Notifications (poNotifyRequestor + svcNotify through the mailer/outbox) + Tax Computation report + posting-blocked activity-log rows + batch-2 leftovers (receipt allocation, period-filtered sub-journals, sitypes edit) | ✅ done on `batch-10/notifications-taxcomp` (2026-11-30) |
| 10 | Notifications (poNotifyRequestor + svcNotify through the mailer/outbox) + Tax Computation report + posting-blocked activity-log rows + batch-2 leftovers (receipt allocation, period-filtered sub-journals, sitypes edit) | ✅ done on `batch-10/notifications-taxcomp` (2026-11-30) |
| 11 | Party allocation (Customer/Supplier/GL) in imported journal/batch lines | ✅ done (2026-12-01, commit `c345cf4`) |
| 12 | Historic sales-invoice CSV import (third-party "Tax Invoice Export" — auto-creates customers + item types, VAT-inclusive totals) | ✅ done on `feat/si-csv-import` (2026-12-03) |
| after | legacy localStorage backfill importer (no oracle — needs own design, plan §7 open option); then update `main` on GitHub (setup.md: only when the whole conversion is done) | deferred |

## Batch 12 — done (2026-12-03)

Branch `feat/si-csv-import`. No migration (sales_invoices.ref / customers / sales_item_types all existed). New feature with **no legacy oracle** — the source format is a third-party "Tax Invoice Export" CSV (`C:\Users\James\Downloads\TaxInvoiceExport (2).csv` shape: 9 fixed columns Customer Name/Document Number/Customer Ref./Date dd/mm/yyyy/Due Date/Total/Amount Due/Printed/Status, then variable per-item-type amount columns, garbage trailing blank-headed column).

### What landed
- **`POST /api/sales-invoices/import`** (`sales.routes.ts`, guard `customers:trans`): one all-or-nothing `withTx` — customers matched by `lower(btrim(name))` (auto-created CUST-codes), item columns matched to `sales_item_types` by name (auto-created NI-codes with a caller-chosen income GL, vat '15', price 0), `checkPostingDate` cached per unique date, app-side re-import guard on `Document Number` → `sales_invoices.ref` (no DB unique constraint), SI-YYYY-NNN via `nextDocRef` offset 42, header + journal (Dr 6100 gross / Cr income per line / Cr 9100 VAT) + `party_ledger` identical to normal SI capture; ledger description carries the origin doc number (`Sales Invoice — INV0000040`). Totals treated **VAT-inclusive**: per line `excl = r2(amt/1.15)`, `vat = amt − excl` (Σ lines re-forms the total exactly). Errors first-then-insert; response `{inserted, newCustomers, newTypes}`. `GET /sales-invoices` now returns `s.ref`.
- **Web `CustSiImportComponent`** (`customers-trans.pages.ts`), hosted on the Sales Invoices tab via an "Import historic invoices" button: file/paste modal, header read **by name** (not position), item columns = headed columns after Status (blank headers dropped), dd/mm/yyyy → ISO, per-row error chips (blank customer/dates, due<date, bad total, Σ-mismatch, part-paid (`Amount Due < Total` → out of scope v1, flagged), all-zero items, duplicate docNo in file, already-imported), "new customer" chips, income-account select shown only when new item types are needed, 250-invoice cap, toast `Imported N invoices · K new customers · M new item types.`
- `CustSiComponent.reload()` hardening: `/inv/items` + `/sitypes` fetches now fail soft (`catch → []`) — previously one denied endpoint 403'd the whole `Promise.all` and left the tab empty for users without those section rights.

### Validated (24-check API smoke + browser pass, against a throwaway "ZZ Import Smoke Test" company on the Neon DB — created and deleted by script, real data untouched)
- API: import 201 (`inserted 2 · newCustomers 2 · newTypes 5`), journal legs exact (Dr 6100 3 950 / Cr income 3 434.78 / Cr 9100 515.22), party_ledger rows + description with origin ref, SI-2026-042 numbering, re-import → `Invoice "INV0000040" has already been imported.`, Σ-mismatch → `The item amounts add up to R 560,00, not the total of R 1 000,00.`, unknown incomeGl 400, viewer 403, aging totals agree.
- Browser (real 37-row export): preview 37 valid · Σ R 58 650 (CSV total), 6 new-customer chips, income select defaulted/picked, toast verbatim, list rows with correct 15/115 splits (1 086.96/163.04 on a 1 250), re-import → all 37 rows chipped `already been imported`, mismatch row flagged + skipped, **Aged Debtors per customer exact (Aviam 600 / Delacube 13 200 / KoaVero 9 900 / Renevatio 21 950 / SAAWE 3 000 / Think Automate 10 000, grand 58 650)**, teardown left zero rows.
- Bugs found while validating: users.access_overrides replaces the whole ACCESS map wholesale (modules absent from the override 403) — surfaced the reload fragility fixed above; `count(*)` arrives as string; `toLocaleString('en-ZA')` uses NBSP separators (test-string traps only).

### Deviations / notes
- Part-paid invoices (Amount Due < Total) not imported — flagged in preview; capture manually or a receipts import later.
- `sales_invoice_lines` still unused (SI stores header only, like capture); imported line detail lives in the journal legs.
- No activity-log for exports; `logEv 'Historic invoices imported'` only.
- Import is all-or-nothing by design — a bad file cannot half-post.

## Batch 10 — done (2026-11-30)

Branch `batch-10/notifications-taxcomp`. Migration `018_batch10_notifications.sql` (`purchase_orders.n_rel date`; `receipts.alloc` jsonb). **Testing was API-smoke-only this session (per user instruction — Playwright browser pass skipped)**: build gates green (tsc api+web; ng build 930.75 kB, budget 950) + a ~25-check Node API smoke script (deleted before commit). Demo DB wiped to clean seed after.

### What landed
- **Posting-blocked log (legacy 2797)**: `checkPostingDate(c, companyId, iso, user?)` now logs `logEv('Posting blocked', iso + ' — ' + err.slice(0,80))` on every rejection — logEv runs on the pool so the row survives the caller's rollback. All 20 call sites across 7 route files now pass `req.user` (script-side balanced-paren rewrite).
- **PO released notification (poNotifyRequestor 5822)**: approve now emails the requestor (employee email via join, `sendAndLog` → outbox row + logEv 'PO released notification'), sets `n_rel = current_date` (sent once), skip conditions verbatim ('no requestor…', 'X has no email address', mailto-mode skip with the curly-quote string). Runs AFTER the tx commits (pool reads can't see uncommitted status — that bug surfaced in the smoke). Route returns `{ok, note}`; the web approve button toasts the note verbatim-like ('Requestor Lerato Dlamini notified (simulated).').
- **Service notifications (svcNotify 5667 + svcNotifyCheck 5679)**: on call create/update AND WO create/update completion, `svcNotifyCheck` emails the customer's `svc_email` once on first save (`n_created`) and once on Completed (`n_done`) — skip/log/toast strings verbatim; mailto skipped; failure logged 'Service notification failed'. Handlers now await it after the tx and return `notify: string[]`; web calls/WO save toasts each note. Internal try/catch — notifications never fail the save.
- **Tax Computation** (`/reports/tax`, ready flag flipped): static verbatim port of the legacy rpt-tax panel (1411) — s22(1) notice + the static demo rows (PBT 314 400 → tax 84 240 → payable 44 240), like batch 8's PAYE/taxcal.
- **sitypes edit** (legacy saveNIT 5402/5408): PATCH `/sitypes/:code` with verbatim validations ('Enter a name.', 'The price cannot be negative.', dup 409 → 'An item type with this name already exists.', 'Choose the income account.'), logEv 'Item type updated'. Web: Edit button prefills the form (title 'Edit NI-xxx', Save Changes), shared toast 'Item type saved.' for add AND edit (legacy verbatim).
- **Receipt allocation** (legacy cust-rcpt 1503 + calcAlloc 2000): `receipts.alloc` jsonb; GET `/open-invoices?cust=` (posted SI docs, outstanding = total − Σ allocs jsonb unwind); POST `/receipts` accepts `alloc: [{inv, amt}]` (skips zero entries, per-invoice customer-match 400, over-allocation 400 'The allocated amounts cannot be more than the amount received.'); web receipt form shows the "Allocate to open invoices" grid + Unallocated amount cell with the legacy color rule (red when negative, green when exactly allocated). Bookkeeping mark only — journal/party_ledger unchanged (same shape as batch-9 bank-matching).
- **Period-filtered sub-journal lists**: Customer/Supplier "This Period" cards get a month select (months derived from the list, newest first, defaults to latest with rows; legacy never implemented the filter — client-side only, no API change).

### Validated (API smoke only — no browser pass this session, per user direction)
- sitypes: edit round-trip + dup 409 + negative price 400. PO: approve note 'Requestor Lerato Dlamini notified (simulated).' + outbox row. Allocation: SI outstanding 1380 exact, receipt 650/500 reduces outstanding, over-allocation 400, unknown invoice 400, wrong-customer invoice 400. svcNotify: skip verbatim ('no Service Email for CUST-001.') on save AND completion; after setting svc_email → 'Service notification simulated to smtp-check@example.com.' + outbox row. Posting-blocked: journal dated 2025-10-20 → verbatim closed-VAT 400 + `activity_log` row 'Posting blocked'.
- Skipped (no oracle / trivial): relay-mode sends, mailto skip (mode simulate), n_created DB flag (endpoint doesn't expose it — skip path proven means the flag path is the same code).

### Deviations / notes
- Tax Computation stays a static demo sheet (legacy had no computation) — same call as batch 8's PAYE/taxcal.
- PO/svc notifications DO write outbox rows (batch-8 capability; legacy wrote none, outbox was statements-only) — extra visibility, noted for the write-up.
- Over-allocation is a new hard guard (legacy only coloured the unallocated cell red and posted anyway).
- "This Period" is a calendar-month filter defined client-side — legacy never implemented it; demo seed shows its latest journal month (2025-03) which keeps the demo card populated.

## Batch 9 — done (2026-11-30)

Branch `batch-9/banking-cashbook`. Migration `017_banking.sql` (`bank_accounts` + `bank_txns`; both added to `reset-demo.mjs` truncate list). `seed.mjs` seeds the legacy demo banks (6000 FNB 62012345678 / 6010 Nedbank 1012345678, both last-recon 31 Mar 2025 by Nomsa Sithole) + 5 FNB statement lines (2 unmatched: direct deposit 84 200, cheque #4412 18 400) whose running balance ends 346 200 so the recon panel reproduces the legacy demo card (stmt 346 200 + 84 200 − 18 400 = book 412 000, diff 0; Nedbank reconciles outright).

### What landed
- **`/api/banking`** (`banking.routes.ts`, guard `requireCan('banking','*')` — legacy module is section-less; admin+accountant+bookkeeper, viewer 403): GET `/banking/accounts` (GL balance via opening+Σ journal moves, statement balance = latest `bank_txns.runbalance` or `stmt_open`, Reconciled chip iff book == stmt + unmatched items, total cash stat), POST/PATCH `/banking/accounts` (GL-link 409 'That GL account is already linked to a bank account.', unknown-account 400), GET `/banking/recon?id=` (statement card + Book Balance card + unreconciled items, adjusted = stmt + Σ unmatched cr − Σ unmatched dr, difference = book − adjusted, last reconciled line), GET/POST `/banking/txns` (statement import: rows JSON parsed client-side, POST marks nothing matched), POST `/banking/txns/:id/match` (pairs an unmatched statement line with the oldest un-matched posted cashbook bank leg of equal magnitude — `journals src_type='cashbook'` + `src_id=gl_code`, matched_ref `ref#seq`; 409 'This transaction is already matched.' / 'No matching cashbook entry found for this amount.'), GET `/banking/batches` + POST `/banking/batches` (cashbook batch: verbatim saveBatch('cx') checks 2267–2279 — 'Enter a batch description.', 'Add at least one line with an amount.', 'Each line needs a description and a contra account.' — plus Choose a bank account. / Unknown account / closed-VAT/ closed-FY posting guards; materialises ONE journal CBB-YYYY-NNN with the VAT legs from the gl-cbatch notice: receipt Dr bank / Cr contra / Cr 9100, payment Dr contra / Dr 6300 / Cr bank, contra select excludes 10xx sales accounts) + PATCH `/banking/batches/:id/post` (Open → Posted, idempotent) + GET `/banking/figures` (bank select + GL balances for the projected tile).
- **Web `pages/banking/banking.pages.ts`**: Accounts tab (stat tiles + table + add/edit form), Bank Reconciliation tab (legacy card pair + Unreconciled Items with Match buttons + 'Everything matches — no unreconciled items.' empty state + 'Fully Reconciled — Difference: R 0.00'), Transactions tab (statement list with Matched/Unmatched chips + CSV paste/file Import modal with verbatim-style row errors: Invalid date / Description required / Enter either a debit or a credit). Banking lands in the sidebar (shell CONVERTED banking → `/banking/accounts`, icon ti-building-bank); bankingTabs = Accounts/Recon/Transactions with verbatim legacy icons.
- **Cash book batch** `@gl/cbatch` in the GL module (gl.pages.ts: `CbbComponent` + `CxImportComponent`) — legacy gl-cbatch 313 port: notice verbatim, batch type select (client-only as legacy), calcBatch stat tiles verbatim (Receipts / Payments · Projected bank balance From <bal> · VAT in batch Out/In), batch list (Net Movement column), CBB importer (cashbook_batch_template.csv download + paste/file preview with verbatim row errors 'Type must be Receipt or Payment' / 'Unknown contra account "x"' / 'VAT must be 15 or 0' / 'Amount must be greater than 0' + Receipts/Payments summary + Replace-existing), toasts 'Batch CBB-… posted.'/'saved open.'.
- **Customers/suppliers rep tabs** (`parties-rep.pages.ts`, one component per tab, route-data kind): cust rlist (Customer Listing — As at, balances incl. available), rreg (Sales Invoice & Credit Note Register, From/To filter, parens for negatives), rage (Age Analysis summary/detailed + as-at + who + hide-zero, AGE_NOTE verbatim), rrec (Debtors Control Rec, agrees-to-control chip); sup rlist / rpur (Purchases & Input VAT by Supplier, s16(3), Claimable/Exempt chips) / rreg (Invoice & DN Register) / rage / rrec (Creditors Control Rec). Export buttons run the batch-7 export engine (PDF/Excel/CSV). New API endpoints: GET `/api/rlist/cust|sup`, `/rreg/cust|sup?from&to`, `/rrec/cust|sup`, `/rpur/sup` (guards customers|suppliers 'rep' — bookkeeper/viewer-without-rep 403).

### Gates — tsc api + web green; ng build 925.0 kB initial (budget raised 900→950 kB)

### Validated (Playwright direct scripts, deleted before commit) — 53 API checks + 7 browser checks, all green on the final pass
- **API**: accounts 2 + FNB gl/stmt 412 000/346 200 diff 0 + Nedbank 95 200 + total 507 200 + lastRecon; recon demo card figures + 2 unmatched items; match w/o cashbook → 409; FNB 5 lines (3 matched), Nedbank 0; cashbook verbatim validation order (desc → lines → nar+contra → Unknown account "9999". → Choose a bank account. → closed VAT Sep/Oct 2025 block); CBB-2025-001 posted with legs Dr 6000 84 200 / Cr 6100 84 200 / Dr 4050 1 000 / Dr 6300 150 / Cr 6000 1 150 (VAT 15/115 on the 1 150 payment), open batch → post → idempotent re-post; match deposit → CBB-2025-001 (then cheques-only table, re-match 409, unmatchable amount 409); statement import (Nedbank balance → 95 320.50, unknown bank 404); bank-acct CRUD (unknown GL 400, dup link 409 ×2); rep tabs: rlist/cust 5 rows+tot 479 500, rlist/sup 44 200, rreg/cust March 5 SI rows desc-sorted excl 111 652.17 + Feb CN-2025-006 negative, rreg/sup PI rows + desc sort, rrec/cust sub 479 500 = GL 6100 diff 0, rrec/sup honest diff −274 500, rpur/sup Bidvest 24 000 → 20 869.57 + 3 130.43 Claimable; thabo (banking 200 + cashbook batch OK, rlist 403), pieter (banking 403, rlist/rrec 200, import 403).
- **Browser (slim suite, per user direction)**: login + must-change → picker; /gl/cbatch renders verbatim notice + list; cx form with the calcBatch tiles; projected balance 412 000 + 84 200 = 496 200; **posted CBB-2025-001 through the UI** (toast 'Batch CBB-2025-001 posted.'), journal legs verified in DB (Dr 6000 84 200 / Cr 6100 73 217.39 / Cr 9100 10 982.61); pieter deep-link /banking/accounts denied (guard redirect + verbatim toast; API 403). The earlier full-suite passes also validated the banking Accounts/Recon/Transactions tabs + recon card figures + tx chips + Customers/Suppliers rep tabs (listing/registers/age/rpur/rrec) in the browser.

### Bugs found & fixed during validation
- **NUMERIC arrives as string without ::float** — match route read `t.dr/cr` raw → `r2('84200.00' + EPSILON)` string-concat NaN; `matched` not in the select → 409 instead of already-matched; recon items lost their `id` → POST url 'undefined' → 22P02 500.
- **party_ledger dates parse as JS Dates** despite the batch-1 DATE parser (parser is per-connection in db.ts pool only for direct casts) — `to_char(entry_date,'YYYY-MM-DD')` in the register; the tsx watcher died mid-session once (stale code served for ~10 min — restart the dev API after edits if behavior doesn't change).
- Register/rpur read party_ledger (seed demo rows live there; document tables are empty on the clean seed) with the legacy derive-from-total (total×100/115) — matches the static demo register exactly; zero-rated/exempt docs would derive wrongly (same flagged divergence as batch 6).

### Deviations / notes
- Recon semantics adopted: outstanding items = UNMATCHED statement lines (deposits added, cheques subtracted); adjusted compared against the GL book balance; demo seed reconciles exactly like the legacy demo card. Match clears the item from outstanding (matching is a bookkeeping mark — legacy's recon was decorative and its numbers are internally inconsistent).
- Cashbook VAT columns are display+VAT-legs as the notice states (output on receipts / input on payments) — contra accounts can also post VAT directly (legacy never materialised GL from these batches at all).
- Per-line dates are validated against the closed-period guards but the materialised journal is dated the batch date (line dates kept client-side only).
- 'Purchases & Input VAT' reads all captured periods (no legacy As-at filter); rsales (Sales by Customer) stays in the reports module only (legacy duplicated it in both places).
- Control rec for suppliers shows an honest difference at demo seed (party_ledger sums 44 200 vs GL 9000 318 700 — the seed's 'other suppliers' rows were never materialised as ledger rows).
- Bank statement import is CSV only (legacy button alerted 'Import bank statement (CSV/OFX).').

### Demo DB state
Wiped back to clean seed after validation (`reset-demo` + `seed`, with bank tables now in the truncate list). Seed passwords: admin `Admin@2025` (+must_change cleared via first-login change), nomsa/thabo/pieter `@2025` seeds.

## Batch 8 — done (2026-11-27)

Branch `batch-8/statements-paye-taxcal`. Migration `016_email_outbox.sql` (`email_outbox` capped at 100 rows/company on insert; `statement_runs` — run history legacy only kept in the DOM).

### What landed
- **Dashboard** (`GET /api/dash?fy&mode`): full dashFin 5287 port server-side — revenue/cos/expAll/net (27% tax), cash/ar/inv/ta/cl/ap/vat/eq via the dr-normal side rule (`'2456'` first digit), opening-TB anchor BASE_START `2024-04-01`/BASE_END `2025-03-31`, monthly revenue bars + Opening bar when the window spans the anchor, top 6 debtors (party_ledger) + top 6 expenses, and renderRatios 5268 verbatim row set with Healthy/Watch chips. All four roles read it (`dashboard:'*'`). Web `pages/dashboard.component.ts` replaced the batch-1 stub (KPI tiles, bars, position, debtors/expenses, 4 ratio cards, FY select + prev/next step + YTD/FY mode, verbatim toasts 'This is the earliest financial year.'/'This is the latest financial year.'). **The legacy demo figures reproduce exactly on the clean seed: revenue 851 000 · expenses 536 600 · net 229 512 · equity 1 900 980 (current ratio 2.49 Healthy).**
- **Customer Statements tab** `/customers/stmt` (customers rep section): buildStatement 3027 port — GET `/api/statement/:code?from&to` (ledger opening + in-window rows + closing EXCLUDING rows after `to`, age buckets via the batch-2 ageParties engine, overdue only when bucket total matches closing, company name/vat/addr/bank/logo from the profile). `core/statement-doc.ts` = verbatim statementHtml 3038 (multi-page chunks of 20 rows, Brought Forward, age strip 120+/90/60/30/Current, Amount Due/Paid, payment details · reference · E&OE), statementText, stmtVars + renderTpl for the {customer}/{date}/{balance}/{overdue_line} templates. Email via POST `/api/statement/send` (server-side `src/mailer.ts` sendEmail port — simulate/relay/mailto; mailto returns a mailto: URL the web opens; outbox row + logEv 'Statement emailed'). PDF print + HTML download + Excel via the export engine (4347 port) + bulk 'Email all with balances' (3127 port — client loop, one POST per customer, legacy-faithful).
- **Statement Run tab** `/customers/run` (customers trans): customer checklist with Select all/With balances/Overdue only/Clear, delivery email/print/both, nil-balance skip with verbatim 'Skipped — nil balance', POST `/api/statement-run` (SR-YYYY-NNN via nextDocRef on ref) + GET `/api/statement-runs` persisting the run card + Previous Statement Runs table; email delivery actually sends per customer through the same send path.
- **Email Outbox** GET/DELETE `/api/outbox` — 3147 status chips (Sent/Simulated/Failed/Opened in email app), Clear with confirm 'Clear the email outbox history?', 100-row cap per company.
- **PAYE / Payroll** `/paye` + **Tax Calendar** `/taxcal`: static verbatim ports of page-paye 1214 and page-taxcal 1239 (payroll summary cards guarded by seed=demo, 2025 tax brackets table, cal items + Annual Compliance Reference). Sidebar icons ti-id-badge / ti-calendar; gating: paye admin+accountant, taxcal all four roles.
- **GL journal importers**: `GlImportComponent` shared by New Journal Entry and Journal Batch forms — paste/file CSV (parseDelim 2327 port: tab/;/, + quoted fields), account code/name matching, verbatim row errors ('Unknown account "x"', 'Enter either a debit or a credit'), preview counts + Debits/Credits + balanced/out-of-balance summary, Replace-existing checkbox, blank-row drop + append (applyBatchLines 2470), toast 'Imported N line(s). Review the lines, then post.'
- styles.css: batch-8 classes appended verbatim (.rr, .mc/.bar, .cal-*, .pe, .cbdg/bdg-*) — missing since batch 1.

### Gates — tsc api + web green; ng build 868.6 kB initial (budget raised 850→900 kB)

### Validated (Playwright direct scripts — deleted before commit) — 33 API checks + 40 browser checks, all green
- **API**: dash figures = legacy demo (rev 851 000 / exp 536 600 / net 229 512 / eq 1 900 980; bars with Opening 851 000; topCust 4), mode=fy; statement CUST-001 closing 128 400 = opening + Σ(dr−cr) with buckets + overdue; send simulate verbatim detail; invalid recipient 400; outbox 1 row → clear; statement-run SR-2025-001/002 persist + list; bookkeeper (no rep) statement/outbox 403 but statement-run OK + dash 200; viewer reads statement + dash 200, send/run 403; mailto mode → status 'Opened in email app' + mailto: URL + outbox row.
- **Browser**: admin dashboard KPIs/bars/ratios/equity R 1 900 980; /customers/stmt paper (STATEMENT, Brought Forward, VAT NOs, age strip), send modal prefilled recipient + 'Simulated send — nothing was delivered (demo mode).' + outbox row, to<from guard verbatim; /customers/run 'Run SR-2025-00X complete' card + previous runs; /paye + /taxcal verbatim; journal entry import: '2 valid, 2 with errors', verbatim row errors, balance summary, grid filled, posted JNL; thabo: stmt deep-link denied + toast, /customers/run allowed, /paye denied; pieter: statements tab loads, email buttons hidden, /paye denied, /taxcal allowed (legacy taxcal:*).

### Bugs found & fixed during validation
- **Dash window bug**: journals dated after `to` fell into the in-window bucket (`else` catch-all) — FY 2024/25 YTD grew with every post dated in 2025/26+; guard now `(!to || d <= to)` like /reports/fin (legacy mv 5605).
- **Password policy traps in the tests**: pwIssues rejects any password containing the username, case-insensitively — 'Admin@2026x7'/'Pieter@2026x' fail; also seeded users whose must_change was cleared in an earlier validation run keep their NEW password after a reseed without... (no — a reseed restores seed passwords; mid-run changes do persist until a wipe).

### Deviations / notes
- **The legacy localStorage backfill importer (plan §7's open option) deferred** — the CSV line importers above are the oracle-backed importer scope; a legacy-localStorage exporter/import tool has no oracle to validate against and needs its own design (journals src_type/src_id are generic so backfill data can map without new migrations).
- Statement run delivery 'print' queues nothing (legacy demo only recorded 'Queued for print'); 'Email & print' appends '· queued for print' to the chip.
- Statement age strip always renders with computed buckets (legacy showed '—' when its hardcoded AGE table missed a customer; the rewrite computes per customer so there is no missing-data case).
- Bulk emails (sendBulk) skip the per-customer modal — same as legacy sendAllStatements, which used the SMTP templates directly.
- Outbox clear guard is customers:rep (the tab's section); legacy had no explicit check on clearOutbox — viewer can clear, verbatim quirk.
- Statement runs were DOM-only in legacy (lost per session) — persisted here; run numbering is per company per year prefix instead of legacy srN resetting on reload.
- Mailto bulk emails open one mailtab per customer, exactly like legacy.
- Dashboard tax row is fixed 27% (dashFin 5291 verbatim; companies.tax_rate exists but legacy didn't read it here).

### Next session — resume pointers
- Batch 9 scope: Banking (legacy 1103+ pages, bank statement balance/reconciliation/transactions + cashbook batch importer `cx` 2321/2414 from batch 2's deferred list) + customers/suppliers rep tabs never ported (cust: rlist 471, rreg/rage/rrec 473-479; sup: rlist/rpur/rreg/rage/rrec 656). Only the reports-module versions of some of these shipped (Sales by Customer, PO, GRN, Supplier Invoices).
- Batch 10 scope: wire poNotifyRequestor + svcNotify through `src/mailer.ts` + outbox (both cols/hooks already exist: supplier_invoices notifications, service_calls n_created/n_done), Tax Computation report (repTabs ready:false row: legacy source around 4134+), checkPostingDate logEv hook (blocked attempts currently unlogged — batch 6 note), batch-2 deviation leftovers (receipt allocation to invoices, sub-journal period filters, sitypes rename/edit).
- Demo seed timeline note: today (2026-11-27) is OUTSIDE the seeded open FY (2025/26 ends 2026-03-31) — posting dates in tests must use ≤ 2026-03-31, or the FY gap guard rejects with verbatim 'No financial year exists for …'.
- Test-account passwords after a mid-session validation: a change-password during validation persists until reset-demo; after the wipe they're the `@2025` seeds again. Validation scripts must use username-free passwords (pwIssues rule).

## Batch 7 — done (2026-11-26)

Branch `batch-7/reports-budgets-exports`. Migration `015_budgets.sql` (budgets table: company_id+fy_id+code unique, months jsonb[12]; financial_years.closing jsonb). Also: `scripts/migrate.mjs` now hashes LF-normalized SQL (all 14 stored checksums were LF; `core.autocrlf=true` checkouts hash CRLF → every run false-ERRORED 'file changed'). Seed fix below.

### What landed
- **`/api/reports`** (reports.routes.ts, guard `requireCan('reports','rep')` — section-less module like legacy canMod('reports')): GET `/reports/fin?from&to` (per account: opening + movements-before-`from` + in-window + maxDate — the web derives cum/plNet/adj exactly like legacy finModel 5599), GET/PUT/DELETE `/reports/budget` (verbatim strings: 'This financial year is closed.', 'Budget amounts must be zero or more.', 'This financial year is closed.', viewer 403 'You do not have access to this area.'), GET `/reports/assets?month=` (one query serves Asset Register + Depreciation Schedule: doneAll all-time / doneTo ≤ month / postedAmt in month), GET `/reports/stk` (on-hand + pqNet issued + value).
- **Read-guard widening** (`requireCanEither` in middleware): list endpoints a reports holder may read — /purchase-orders, /grns, /supplier-invoices, /parts/requests, /parts/returns, /vat/periods + /vat/detail (GETs only; writes unchanged). Legacy reports read all module DATA. `/vat/periods` response now carries `outEx`/`inEx` for the VAT201 panel.
- **fys.routes.ts**: GET /fys recomputes **open-year income/expenses** from journal_lines (groups 1/3 = income as credit-normal, 2/4 = expenses; closed years keep the frozen `closing` snapshot). Close now materializes the **CLS-YYYY-YY journal** (src_type 'fyclose', dated fy.end, bypasses checkPostingDate — system posting): Dr income accounts, Cr expense accounts, net to 7010; zero-activity years record closing with no journal (postJournal refuses empty). `closing` snapshot {ref,income,expenses,net} + history note 'Closing journal CLS-… · net profit R…'. **Open-batch closeCheck wired** (journals src_type='batch' status='Open' dated in FY → 'N open (unposted) batch(es) dated in this year: …. Post them first.'). **Batch-1 handover bug fixed** — close set is_current=false on the NEXT year and never cleared the closed one; now legacy 2838 semantics. Reopen deletes the CLS journal + lines and notes '· closing journal <ref> reversed'. Delete-FY blocks when computed totals ≠ 0 (legacy compared its stored seeds, which were always 0 for open years — see deviations).
- **Web `core/export.ts`**: verbatim port of the export engine (zipStore/buildXlsx/buildPdf/buildCsv, HW width table, CP glyph map, fileBase naming). `Exporter` service takes {title, sections:[{cols,rows,totals}]} — REPDATA semantics (4084).
- **Web `pages/reports/reports.pages.ts`**: one component for all 22 tabs (route data), shared VTable renderer (sec/tt/tg rows, dash-for-zero cells), FIN filter bar port (fy select/from/to shared across tb+pl+bs like legacy FIN, plus TB Balances mov-only + Show non-zero toggles), budget editor (annual spread budSpread 4421 verbatim, net row, save/clear/confirm), and every other panel ported: TB/PL/BS, VAT201 + VAT Period Summary (from /vat/periods), Financial Years Summary (from /fys), Asset Register + Depreciation, Contract Schedule, Contract Billing, Meter Usage, Service Calls, Work Orders, Sales by Customer, Purchase Orders, Goods Received, Supplier Invoices, Part Requests, Part Returns, Stock on Hand. Export buttons (PDF/Excel/CSV) on every panel.
- **ModTabsComponent** now takes optional `secLabels` in route data and derives the section bar from the tabs' own keys (`fin/stat/ops/bud` for reports) — previously secs() hard-coded the legacy four keys and every custom-keyed module rendered without its section bar.
- **YearsComponent**: close dialog port (openCloseFY 2889): Open-Batch + earlier-year + year-end checks, closing journal preview (per-account lines + 'Net profit/loss of … moves to Retained Earnings.'), confirm checkbox ('Tick the box to confirm.'), toast 'FY … closed.'; Income/Expenses/Net columns live.
- **Parked doc exports landed**: svExport ports (WO list + WIP list buttons) and PO Print / GRN PDF doc buttons via the export engine.

### Gates — tsc api + web green; ng build 817.8 kB initial (budget raised 750→850 kB)

### Validated (Playwright direct script — MCP plugin not used; scripts deleted before commit) — 41 API + ~53 browser checks, all green on final pass
- **API**: /reports/fin shapes + FY-scoped window, budget round-trip + verbatim errors + viewer/thabo 403s, VAT periods outEx/inEx via reports holder, open-batch closeCheck verbatim + clear-then-close, close-preview checks + journal lines (Dr 1000 / Cr 4000) + RE note, close → CLS-2024-25 materialized + snapshot frozen + closed-FY posting blocked verbatim, reopen → journal deleted + figures recomputed (200/200), delete guard, widened reads for pieter (PO/GRN/sinv/preq/pret/vat 200, writes 403).
- **Browser**: admin fresh seed → change-pw → picker → dashboard; TB 43 grouped rows + balanced line 'Total Debits = Total Credits = R 2 912 100', non-zero + movements modes, CSV/PDF/XLSX downloads (byte-checked: PK zip / %PDF-1.4 … %%EOF); PL totals; **BS balances at R 2 356 900 = legacy demo figure**; VAT201 vendor/box rows + Closed · Submitted periods; fyr table; budget grid → annual 120 000 spreads to 12 × 10 000 → save toast → BvA rows with variance; all 14 ops panels render (or verbatim 'Nothing to report for these filters.'); years close dialog checks + preview + unticked verbatim + close/reopen toasts; pieter/thabo deny paths (sidebar links hidden, deep-link → dashboard + 'You do not have access to this area.', /reports 403s).

### Bugs found & fixed during validation
- **Seed opening balances were not a balanced signed TB** (batch-1): credit-side accounts stored as positive display values and groups 4030–4070 were zeroed — Σ exactly 21 400 out vs the legacy hand table → restored the five legacy values (9 500/5 000/2 500/1 200/3 200); the fin model also side-normalizes opening balances like glEnqSync 5588 (dr-normal = digit 2/4/5/6, flip credit-side once). BS/TB now balance; storage unchanged (display-normal) so batch-1/2 consumers keep their behavior.
- **pg Client.query unbound**: passing `c.query` (bound param of `typeof q`) crashed `this._Promise` — must `c.query.bind(c)` when handing tx clients around unbound.
- `assets.cust` → `cust_code` (42703) in /reports/assets; `/parts/returns` returns `{rows, issued}` (needed unwrap, `slice` on object crashed the panel).
- **Zoneless 'Should be run in update mode'** — calling `cdr.detectChanges()` in an await-continuation throws in Angular 22; removed every call in the reports component (signals render), plus a `budBump()` shallow-copy helper for same-ref signal bumps. Batch pages that still do this work today — but don't add new ones inside microtasks.
- **ModTabs secs() bug** (above) — also explains the reports sec-bar never rendering.
- Totals rows now only render when data rows exist (legacy repTable 4089 rule); empty tables show 'Nothing to report for these filters.'

### Deviations / notes
- **Tax Computation report deferred with PAYE/taxcal** (tab marked ready:false).
- Close preview lists the **per-account** closing lines that will post (legacy preview showed aggregate rows labelled 'Income accounts (4xxx)'/'Expense accounts (5xxx)' — the digits don't match this COA and the aggregated journal was never materialized in legacy; per-account preview is the truthful port).
- `exportDom` (export arbitrary on-screen DOM tables) not ported — every panel exports via its REPDATA section instead.
- Export engine keeps client-side zip/pdf bytes; no server involvement, no activity-log row for exports (legacy logged 'Report exported'; hook up via an API call later if wanted).
- BvA 'Actual' reads the all-time account balance (legacy actualOf 4440), sign-normalized per side.
- Ops-report reads ride widened module list endpoints (read-only) — viewer sees every ops panel it has module access for; procurement/inventory-trans reports are visible to reports holders only.
- Budget PUT with an unknown fy id falls back to the default FY (legacy keyed BUD by FY-id selects; UI only offers real FYs).
- Meter Usage panel: Opening column reads /billing/meters `opening` (legacy u.op).

### Demo DB state
Wiped back to clean seed after validation (`reset-demo` + `seed`). Seed passwords: admin `Admin@2025` (must_change pending — clear via browser change-pw on first login), nomsa/thabo/pieter `Nomsa@2025`/`Thabo@2025`/`Pieter@2025`. Budgets empty; no FY closures (CLS journal deleted with the reopen cycle; validation artifacts wiped).

## Batch 6 — done (2026-11-26)

Branch `batch-6/vat-periods`. Migrations `013_vat_periods.sql` (vat_periods: id='YYYY-MM' start month, start/end_date, status, closed_at/closed_by, submitted_at, snap jsonb; FK to companies) and `014_vat_period_id_regex.sql` (013 shipped `\\d{4}` in the check-constraint regex → any valid id failed `vat_periods_id_check`; 014 drops/re-adds it correctly. Checksum lock: never edit a migration file — the 013 edit was reverted before commit).

### What landed
- **`vat_periods`**: seeded per company (vatDefaults port, bi-monthly, shifted to the demo timeline: 2025-07/08 closed+submitted · 2025-09/10 closed+submitted · 2025-11/12 open; closes by 'system').
- **`checkPostingDate` (posting.ts)** now also rejects dates inside a **closed VAT period**, verbatim port (3976): 'The VAT period Sep/Oct 2025 is closed, so documents dated 15 Oct 2025 cannot be posted. Reopen it under VAT Returns → VAT Periods.' — every posting route already awaits it, so one edit covers GL journals/batches, SI, CN, receipts, PI, DN, billing run, stock adjust, asset add/dispose/convert/buy-back, depreciation.
- **vat.routes.ts** (flat under /api, guarded `requireCan('vat','*')` — the vat module is section-less; admin+accountant only): GET `/vat/periods` (figures computed in one pass over the five doc sources, snap used when closed), GET `/vat/detail?id=` (doc rows + totals), POST `/vat/periods` (addVatPeriod order verbatim: month regex → "The next period must start on <d>." → overlap), POST `.../close` (verbatim: '…can only be closed after it has ended.' → 'Close X first. VAT periods close oldest first.', freezes snap), POST `.../reopen` (admin-only string verbatim; submitted → SARS block; latest-closed-only), POST `.../submit` (recorded-only SARS submission).
- **Web** `pages/vat/vat.pages.ts`: one VatComponent hosting Dashboard/Detail/VAT Periods by route data tab (ModTabs tabs, all sec 'maint' since the legacy vat module has no sections). Dashboard: Net VAT Payable tile + VAT301 1A/1B/1C/1D/2A rows + effective rate + due date + company VAT no. Detail: doc list with box 1A/2A + Output/Input totals. Periods: add form locked to the month after the latest period, Close/Reopen/View actions, Submit to SARS button disabled until closed & unsubmitted.

### Gates — tsc api + web green; ng build 742.91 kB initial (budget 750 kB)

### Validated (Playwright direct script — MCP plugin failed again this session; deleted before commit) — ~20 API + 24 browser checks, all green
- **API**: figures (SI 4 750/712,50 → box 1A, net 712,50), verbatim block on GL journal dated in closed period AND on SI capture, close-after-403s, close again 400 'This VAT period is not open.', add-period 'must start on' guard, close-oldest-first guard, reopen latest-only (via chain), reopen by non-admin verbatim, submitted reopen block, submit-when-open block, re-submit 409, thabo (no vat access) GET/POST 403 generic deny.
- **Browser**: login → change-pw → picker → dashboard; sidebar VAT Returns live for admin; /vat/dash VAT301 with figures + VAT No. from company profile; picker flips closed period w/ frozen snap chips; /vat/detail SI row (1A, Woolworths, VAT no, totals rows); periods table 3 rows + due dates; add input locked at 2026-01 with 'Starts (follows the last period)'; close confirm → toast 'VAT period closed.' + chip flip; reopen confirm → toast + figures recalc; Submit to SARS → toast 'Recorded as submitted…' + Submitted chip; reopen after submit → verbatim alert 'This period has been submitted to SARS and cannot be reopened.'; thabo: no vat sidebar link + /vat deep-link denied → dashboard.

### Bugs found & fixed during validation
- **`perLastOfMonth` takes a YYYY-MM** — I passed a full date on add (`addMonths(st,len-1)`) → 500 'Invalid time value'; add `.slice(0,7)` first (same family as legacy 4049 which slices explicitly).
- **Add-form lock read the wrong end of a desc-sorted list** — `ps[ps.length-1]` is the OLDEST period; legacy pops the asc-sorted last (the LATEST). Fixed to `ps[0]`.
- 013 regex escape (above).

### Deviations / notes
- **VAT figures use the stored `excl`/`vat` columns** (rewrite source of truth) instead of legacy's derive-from-total (`incl×15/115`); identical numbers for Standard 15% docs. Divergence: a zero-rated credit note's VAT input legacy computed from the total; rewrite reports 0 (correct SA treatment). Flag before batch 7.
- Legacy `logEv('Posting blocked', …)` on rejected dates NOT ported — checkPostingDate runs inside the posting tx without the user context; the blocked attempt still returns the verbatim string. Add a log hook in a later batch if the activity trail matters.
- New server guards with no legacy equivalent (legacy relied on UI-only paths): 'No such VAT period.', 'This VAT period is not open.', 'Choose valid period length — 1 (monthly), 2 (bi-monthly) or 6 (six-monthly).', re-submit 409 'This period has already been submitted.' (legacy submitVat returned silently).
- VAT201 report panel + VAT Period Summary report stay with batch 7 (export engine).
- Submit records a manual submission only (prototype is not connected to SARS eFiling — same as legacy confirm text).
- POST /vat/periods requires `{m, len}`; length 1/2/6 only (legacy select).

### Demo DB state
Wiped back to clean seed after validation (`reset-demo` + `seed` reproduce; seed now inserts the three VAT periods above). Seed passwords: admin `Admin@2025` (+ browser change-pw clears must_change), nomsa/thabo/pieter `Nomsa@2025`/`Thabo@2025`/`Pieter@2025` with must_change pending.

## Batch 5 — done (2026-11-25)

Branch `batch-5/procurement-buybacks`, committed. Migrations `010_procurement_buybacks.sql` (purchase_orders + lines, goods_received + lines, asset_buybacks, asset_conversions, supplier_invoices.gnr/po columns, assets.acq_date), `011_grn_line_prices.sql` (price/vat on GRN lines, legacy grnVal), `012_grn_fk_setnull.sql` (column-list SET NULL).

### Gates — tsc api + web green; ng build 728.53 kB initial (budget 750 kB)

### Validated (direct Playwright script, MCP plugin failed again; deleted before commit) — 63 API + 12 browser checks, all green
- **POs**: validation order verbatim (sup → date → due → due<order → empty lines → per-line desc/qty/price), numbering PO-00001…, list totals per poTotals (line-r2, line-vat), draft edit, **bookkeeper PO list 200** (legacy `bookkeeper: procurement:'*'`), **approve 403 verbatim** "Only an administrator or accountant can approve purchase orders.", approve/mark-sent/cancel paths, draft delete, viewer create 403.
- **GRN**: guards verbatim (sup → po → sup mismatch → date → before order date → over-receive "…outstanding on â€œXâ€" (n)" → all-zero "Enter a received quantity for at least one line."), partial receive → PO Part received, second GRN → Received + nst/stock rows (`Goods received — PO-…`), GRN list lines.
- **PI ↔ GRN**: capture against GRN → GRN chip Invoiced + PI list subline + double-invoice 409; grn-lookup.
- **Buy-back**: validation order verbatim (cust → asset → date → price → res<price → life), glBB legs **Dr 5000 / Dr 6300 / Cr 6100**, party_ledger credit row ("Asset buy-back — <desc>"), asset flips to company at price+buyback date, owner→null / sup=customer name, BB list total incl VAT.
- **Conversion**: validation order verbatim (asset → date → before acquisition → res<cost → from≠to), glCV legs **Dr 5020 / Cr 6200**, asset → company (acq_date keeps original purchase date), CV list, **5020 Rental Equipment auto-created on first conversion (ensureRentGL port)**.
- **Browser**: login → dashboard, PO tab list + New PO modal (empty-save verbatim error), PO row Received chip, GRN tab rows + linked PI, PI list GRN subline, buybacks/conversions tabs render, register card buttons.

### Bugs found & fixed during validation
- **`p.ordered_by as by` → 500**: `by` is reserved SQL — unquoted reserved-word aliases die too (same gotcha family as camelCase aliases).
- **goods_received_lines has grn_id, not po_id** — two receive-count queries joined wrongly (42703); fixed with join through goods_received.
- **Draft-PO delete left orphan lines** (purchase_order_lines has no FK) → next create hit 23505 "conflicts… already saved"; delete lines explicitly.
- **Composite FK ON DELETE SET NULL nulls ALL FK columns** — `supplier_invoices.grn_id (company_id, grn_id) ON DELETE SET NULL` nulled NOT NULL company_id → 23502 on any GRN deletion. Migration 012: `ON DELETE SET NULL (grn_id)` column-list syntax (PG15+/Neon).
- **CV update had an unused bound param** ($3 in params but not in SQL) → 42P18 "could not determine data type of parameter".
- **CV route never selected `a.atype`** → every conversion of a valid warehouse asset failed "Select the warehouse asset to convert."
- **`GET /companies` for non-admins required explicit access rows** (batch-1 bug, surfaced here): denied the legacy userCos semantics "no rows = all companies"; now uses the same `companiesFor` as login.
- Demo seed FYs end 2026-03-31 — validation dates used 2025-11 dates in the open 2025/26 FY.

### Deviations / notes
- PO print (printPO) and GRN view doc (viewGRN) deferred with the batch-7 export engine (same as svExport/WO exports).
- PO approval notification email (poNotifyRequestor) deferred to the outbox batch; approve toast notes it.
- PO status endpoint also supports `Received`, but received_date is normally set through GRN completion (legacy poStatus path kept for completeness).
- Buy-back/conversion account checks ("Buy-back needs account X on the Chart of Accounts.") are new 400 guards — legacy derived journals silently skipped missing accounts (dep-posting precedent from batch 4).
- Buy-Back/Convert buttons on the Asset Register link to the BB/CV history tabs (modal opens there) instead of opening in place.
- `assets.acq_date` added — legacy stored the pre-conversion purchase date in `acqDate` (parity for data, no UI reader).

### Demo DB state
Wiped back to clean seed (batch-5 artifacts deleted — deterministic, re-creatable): `npm run reset-demo -w @numera/api` + `npm run seed` reproduce. Passwords after reseed: admin `Numera@2026nx` (browser flow cleared must_change), nomsa/thabo/pieter `@2025` seed passwords with must_change pending.

## Batch 4 — done (2026-11-24)

Branch `batch-4/service-workorders`, committed. Migration `009_service.sql` (call_types, sla_targets, service_calls, call_requests, work_orders + wo_parts, part_requests/returns, asset_services, asset_depreciation; backfills account 6210 Work in Progress + call-type/SLA seeds for every company).

### Gates — tsc api + web green; ng build 686.50 kB initial (budget raised to 750 kB)

### Validated (Playwright direct scripts — MCP plugin failed to connect again; deleted before commit)
- Admin UI pass (21/22 → 22/22 after poll-based waits): login → dashboard, sidebar Service live (`/service/calls`), calls list + 4 stat cards, empty-save verbatim "Select the customer.", customer→asset filtered options, covered-contract hint ("Covered by contract CON-… (…)."/"…the call may be chargeable."), save toast `Service call SC-00xxx saved.`, WO modal (call options exclude calls with open WOs; instr prefill from call), save toast, **Print WO popup contains "WORK ORDER" doc**, WIP rows + stats, SLA inputs 8 + verbatim res<resp block, svctypes tab live (4 seeds, add/toggle/delete with guards), dep rows with Posted/Pending chips, asset service history rows (from completed calls), part request rows + availability fill.
- API smoke (~35 checks): SLA defaults (Urgent 0/1 · Res 2/5), PUT validation "The resolve target cannot be shorter than the respond target.", call validation order verbatim (3754–3772): cust → asset link → "That asset is not active." → future logged → "Choose a technician before setting the status to…", Logged+tech auto-flip to Assigned, start w/o tech "Assign a technician first.", request create/convert (call SC from RQ, contact appended to descr), WO guards verbatim ("Choose the technician.", "That call already has an open work order.", sched-before-logged, completed-date rules), **GL materialisation**: PR issue w/ WO → Dr 6210 / Cr cat inv (`Parts issued to WIP`), direct issue → Dr cos / Cr inv, WO completion → call completed + cost = wo parts + asset svc history + per-request `WIP to Cost of Sales` (Dr COS / Cr 6210), post-completion good return → Dr inv / Cr cos; dep run: pending states per depRows port, post → Dr 4020 / Cr 5010 single DEP-000x journal, re-post "Nothing to post for 2026-11."; employee tech-removal guard `"Pieter Botha is assigned to service calls, so the Technician role cannot be removed."`, delete guard now counts calls ("used on a service call").

### Bugs found & fixed during validation
- **pg lowercases unquoted SQL aliases**: `as postedAmt` arrives as `postedamt` → `a.postedAmt` read as `undefined` → dep amounts NaN (JSON null). Rule: quote camelCase aliases (`as "postedAmt"`).
- **`nullif($n,'')` on a date column throws 42804** ('column "sched" is of type date but expression is of type text'): pg infers the param from context. Use `nullif($n::text,'')::date`. (Bulk sed also wrongly cast `tech_code` in the WO insert — caught by smoke 22007.)
- **Route collision**: contracts already defines `GET /staff` → service staff endpoint renamed `/techs` (matches legacy DATA.techs). Call-types live on the flat service router (`/api/call-types`) even though guarded by `settings:svctypes` — settings router mounts under `/api/settings`.
- Component `save()` dereferenced `this.edit()!.code` before create/update branch → crash on create; fixed to `?.code ?? ''` in calls + WO components.
- SLA targets PUT with only some priorities overwrites only listed rows (legacy saves all 4 from the grid; UI always sends all 4).

### Deviations / notes
- **Depreciation now posts to GL** (Dr 4020/Cr 5010, one journal per run, ref DEP-000x, src `Depreciation`, src_id = month) — legacy `glJournal()` never derived dep journals (register + GL disagreed). Deliberate, flagged for batch 7.
- **glWip materialised at events** (issue / return / WO completion) instead of legacy's derived-at-render: same numbers for the normal flow; edge case — a return on a completed call before `cd` (= max(completed, issued)) can't know future completion, mapped as: no-WO returns and post-completion-date returns → COS, earlier returns → out of WIP.
- WO/WIP PDF-Excel exports (svExport) deferred with the batch-7 export engine.
- Service notification emails (svcNotify, customer Service Email) deferred to the outbox/notification batch — `n_created`/`n_done` columns exist for it.
- Call-type delete 409 strings are new (legacy blocked silently); "at least one stays active" toggle guard verbatim (toast → 400).
- WIP `/api/wip` computes age/hours/parts/slaState server-side (legacy rendered client-side); part-availability keeps legacy semantics — issued parts reduce availability (onhand − net issued) but stock_moves/card are untouched, as legacy.
- Viewer keeps `service:'*'` (legacy quirk, ported verbatim — same as cbilling).

### Demo DB artifacts
SC-0001..0019 (incl. completed SC-0001 → AST-0004 svc history), WO-0001..0011, RQ-0001, PR-00001..7, PT-00001.., SLA Low restored to 5/10, call types back to the 4 seeds, journals: `Parts issued to WIP` / `Parts issued` / `Part return` / `WIP to Cost of Sales` / DEP-0001. EM-0001 Pieter Botha is a Technician (is_tech=true, seed updated too). Account **6210 Work in Progress** added to demo COA (both seed copies updated).

## Batch 3 — done (2026-11-24)

Branch `batch-3/contracts-billing`, committed. Migration `008_contracts.sql`. Scope: contracts + billing + minimal assets (register-only) + employees (batch 4 gets depreciation/service).

### Gates — tsc api + web green; ng build 611.87 kB initial

### Bug found & fixed during final validation
- **SPA login lost access map**: `POST /auth/login` returned only `{user, companies}`, so the login component never populated `auth.access` — `authGuard` short-circuits when `user()` is set, so `/auth/me` was never called, leaving `access = {}`. Truthy-but-empty override made `accOf` return an empty access map → sidebar items disabled and `canSecGuard` denied everything until a full page reload (this is also the real cause of last session's "company-picker tile didn't fire" note — that flow needs a 2-company user, which the DB no longer has). Fix: login response now includes `access: effAccess(u)` and the login component sets it.

### Validated (Playwright, direct scripts — Playwright MCP plugin failed to connect this session)
- **thabo (bookkeeper) per-role gating** (15/15 PASS): login (seed `Thabo@2025` → change-password → `Mokoena@2026`, must_change cleared — DB had been reset), admin tile click on /company-picker (forced URL — single-company DB, tiles render late, click auto-waits and lands on /dashboard), nav shows Contract Billing/Assets/Contract Management enabled with correct hrefs, `/cbilling/run` + `/customers/cinvc` open, `/settings/ctypes|employees` deny-redirect to /dashboard with verbatim toast "You do not have access to this area.", POST `/api/ctypes` + `/api/settings/employees` → 403, GET `/api/billing/periods` → 200. (Contracts endpoints mount at `/api`, not `/api/contracts` — `/api/ctypes`, `/api/contracts`, `/api/escalations`.)
- **Invoice modal Print/Download** (`InvModalComponent`): Download → `Invoice_CINV-00004.html`; Print → popup contains the invoice doc.

### Demo DB state
Seed artifacts (batch 2) + FY 2026/27 (2026-04-01–2027-03-31 open), AST-0007 (Dell Precision, 2025-06-15), AST-0006 Disposed (2026-11-11), CON-0005 (Woolworths, Service 1 500 ×24, start 2026-11-11), CINV-00001..00004, meter readings CON-0004 M1/M2 billed in 2025-03, ESC-0001. Period 2025-03 **closed**, 2025-04 open (blocked until readings captured). Passwords: admin `N@mera2026!`, nomsa `Numera@2026nx`, thabo `Mokoena@2026`, pieter `DeWet@2026n`.

### Validated with Playwright (admin on Demo Company unless noted)
- **Billing periods** `/cbilling/periods`: Close 2025-03 (verbatim confirm + toast "Period 2025-03 closed.", closedAt/closedBy rendered), Reopen (dialog "Readings and invoices in it can then be added to again."), re-close, blockers — Close 2025-04 → 400 verbatim blocker list ("CON-0004 AST-0004 Mono: no closing reading" ×2).
- **Escalation** `/cbilling/escalate`: empty list was Neon-latency mis-read (list fine); validation order verbatim ('Enter the increase — it must be greater than zero.' → 'A percentage increase cannot exceed 100%.' → 'Enter the date the escalation takes effect.' → 'Select at least one contract item or meter to escalate.'); applied ESC-0001 5% eff 2026-01-01 → line 6 500 → **6 825** displayed, Last escalated 1 Jan 2026, history row "ESC-0001 | 11 Nov 2026 | 1 Jan 2026 | 5% | … | admin"; already-escalated check verbatim ("CON-0001 · … was already escalated from 1 Jan 2026. Choose a later effective date.").
- **Settings ▸ Ctypes** `/settings/ctypes`: empty form → "Choose a GL revenue account." (after schema fix); add "Maintenance Plan" (toast "Contract type saved."), delete unused with confirm `Delete "Maintenance Plan"?`, in-use meter delete → `"Mono" is used on a meter and cannot be deleted. Deactivate it instead.` (400), deactivate/activate Mono round-trip (Active↔Inactive chips).
- **Settings ▸ Employees** `/settings/employees` (after path fix): seeded EM-0001..0003 listed w/ roles + use counts; empty add → "Enter the employee's name."; added EM-0004 Sipho Ndlovu, edit (roles toggled), dup + role-removal guards verbatim ("Tick at least one role.", "Naledi Khumalo is the Contract Manager on CON-0003, so that role cannot be removed."), in-use delete 409 ("Pieter Botha is used on a contract and cannot be deleted. Deactivate instead."), deactivate/re-activate Lerato, delete Sipho (confirm `Delete Sipho Ndlovu?`) — DB back to seed state.
- **Customers ▸ Contract Invoices** `/customers/cinvc` (after route fix): lists CINV-00001..00004 w/ line detail, View modal (due 30/04/2025, payment details, VAT Act §20 footer), Shoprite filter narrows to 2.
- **Per-role gating**: pieter (viewer, `Pieter@2025` seed, must_change cleared via change-password → now `DeWet@2026n`): /settings/employees → /dashboard redirect, /customers/cinvc → /dashboard, POST /api/settings/employees 403 "You do not have access to this area."; **/cbilling/run LOADS** — verbatim legacy (`viewer: { cbilling: '*' }` grants trans; confirmed canSec 2541).

### Batch 3 deviations / notes (for the write-up)
- Legacy alert() replaced by toast for dispose/date-guard errors (same verbatim strings).
- Meter invoice description lacks legacy thousand separators ("12500 → 13050").
- ctypes/mtypes/employees Delete-for-unused + guard strings are new (legacy list had no delete; legacy toggle-only for in-use).
- Viewer `cbilling:'*'` means viewer CAN open Billing Run / post (legacy quirk, ported verbatim; don't "fix" without flagging).
- Settings sitypes/svctypes from batch 1; ctype/mtype 'Description' column empty for seeds (descr nullable).

## Batch 2 — done (2026-11-11)

Branch `batch-2/masterdata-ar-ap-gl`. Migration 007 (`007_masterdata_tx.sql`) applied. Gates green: `tsc --noEmit` api + web, `ng build` 514 kB (initial budget raised to 600 kB warning in `apps/web/angular.json`).

### Validated with Playwright (all admin unless noted)
- **Customers**: list/stats/edit prefill+save, SI (price autofill, verbatim stock error, post), receipt, journals CJ-2025-001/002 (posting preview 6100 dr / contra cr), credit note CN-2025-009 (R900/R135), account enquiry (closing 128 400, credit-limit sub-labels), aged debtors (verbatim 5-bucket headers, "Total (agrees to GL 6100)" R478 865).
- **Suppliers**: list, SUP-006 Multiplate Printers (defaultExp 4050), supplier journal SJ-2025-001 (preview credits 9000/debits 4050, This Period row), aged creditors (all balances in 120+ bucket for 2025-11 dates, total R46 700 agrees to GL 9000), supplier account enquiry (0 → 2 500 → 2 500).
- **Procurement**: PI capture PI-2025-023 (Multiplate MP-7781, 2025-11-13, 3 200/480/3 680) with defaultExp prefill on supplier select; duplicate theirNo → verbatim 409 "This supplier invoice number has already been captured."; debit note DN-2025-004 (500/75/575) renders in list.
- **Inventory**: items (7 items/4 groups; CS-001 35 on hand = 40 − 5 from SI-2025-042; OE-002 Low Stock at qty 5); categories (add CAT-06 Packaging gl 6200/cos 2000/sales 1000; empty-name → verbatim 40-char error; delete-with-items → 409 "The category still has items and cannot be deleted."); add item PK-001 Bubble Wrap (dup SKU → "The SKU PK-001 already exists."); stock card (opening 40 → sale −5 → closing 35, value R2 975); valuation by category (R77 629 total incl. PK-001, "agrees to GL 6200").
- **GL**: journal entry — unbalanced (1000/500) → verbatim "Cannot post: debits must equal credits and be greater than zero."; balanced JNL-2025-098 Bank fees correction posted; batches — GJB-2025-010 Save as Open → Post from list (journal_lines appear), unbalanced GJB-2025-011 Post → "Cannot post: this batch is out of balance."; account enquiry 4060 (0 → dr300 → 300, Net debit movement/Debit balance labels); journal enquiry (all module postings listed, search "surcharge" filters, from-date filter works).
- **Settings sitypes**: tab live, NI-004 Consulting Fee added, deactivated → Inactive chip.
- **Per-role gating**: nomsa `Bafana@2026`, thabo `Mokoena@2026`, pieter `DeWet@2026n` (must_change clears on first login). Accountant: full finance/ops nav + users 403; bookkeeper: gl `trans,enq` only — COA Add Account button hidden + POST /api/accounts 403 + deny redirect to /dashboard; viewer: no trans/maint — deep-link /suppliers/jnl redirects to dashboard, POST /api/sup-journal 403.
- GL journal-lines endpoint lists every module posting (SI/DN/PI/SJ/CJ/CN/RCP/JNL/GJB) with correct dr/cr legs — posting-time `journal_lines` design confirmed end to end.

### Bugs found & fixed during validation
- `procurement.pages.ts`: PI expense-account prefill came from `sups()[0]`, not the selected supplier → `pickSup()` on supplier change.
- `procurement.pages.ts`: DN list read `d.ex` but API returns `excl` → "R 0,00"; renamed.
- `inventory.routes.ts`: `catSchema` regex on gl/cos/sales short-circuited the verbatim legacy messages with the generic 400 → plain `z.string()` (server checks at legacy 4775–4787 order already existed).
- `gl.pages.ts`: journal-enquiry search box never filtered — `filtered` was a `computed` reading plain-property `q` (untracked) → plain accessor arrow.
- Cross-cutting render note (not a bug): DOM reads ~1.5s after navigation often show the empty state before Neon latency + zoneless flush land; re-probe or verify via `fetch('/api/...')`.

### Demo DB artifacts
SUP-006 · SJ-2025-001 · PI-2025-023 · DN-2025-004 · CN-2025-009 · RCP-2025-024 · CJ-2025-001/002 · JNL-2025-098 · GJB-2025-010/011 · CAT-06 Packaging · PK-001 · NI-004 (Inactive). `reset-demo.mjs` restores a clean seed.

### Batch 2 deviations (deliberate)
- Auto refs (JNL-/GJB-/PI-/DN-/…) instead of legacy pre-computed doc numbers.
- Receipt allocation to specific invoices omitted (single GL receipt).
- Categories table subset; 'Add Account'/'Add Category' merged into tabs.
- SI list chips Overdue/Sent only (legacy had more states).
- CN/DN persisted as documents (legacy was list-based).
- Sub-journal "This Period" lists not period-filtered.
- sitypes deactivate-only (no rename/edit).
- Rep/cashbook batches deferred.
- Category GL-account selects list all accounts; first-digit guard enforces asset/expense/income serverside (legacy filtered in UI).

## Batch 1 — what exists now

- Branch `batch-1/auth-gl-foundation`, commit `5d6978e`. Dev servers: `npm run dev:api` (:8788) + `npm run dev:web` (:4200).
- API: auth (login/lockout/must_change/change-password), users CRUD + access-override PATCH, companies + profile + switch/delete, FYs (validate/close/reopen/set-current/delete), email settings (AES-256-GCM password, `has_password` only, relay test), accounts CRUD, activity log, `/api/gl/summary`. Sessions = `sessions` table + httpOnly `numera_sid` cookie, idle timeout from `app_settings`.
- Web: login, change-password, company picker, shell (16-module sidebar, unconverted modules dimmed), dashboard stub, settings tabs (company/years/companies/users/roles/email/log; ctypes/sitypes/svctypes/employees render as disabled pills), COA CRUD, toast.
- Migrations 001–006 applied to Neon; seed run (demo company, 26-account COA, 3 FYs 2023/24 closed · 2024/25 current · 2025/26 open, 4 demo users).
- Validated with Playwright: login negatives + lockout, must_change flow, per-role gating matrix (accountant/bookkeeper/viewer nav + API 403s), COA CRUD + system-account rules, users CRUD, roles save/reset, companies switch-without-reload + delete guards, FY gap/close/reopen/set-current/delete, email save + relay-test error, activity log ('—' for failed sign-ins), GL summary.
- Gates green: `ng build` (385 kB), `tsc --noEmit` (api).

### Batch 1 deviations (deliberate)

- Blank companies seed the full 26-account chart at zero balances (legacy blank = empty COA via `CO_BLANK()`) so posting works out of the box.
- FY table Income/Expenses/Net columns read zeros until the report batch (batch 7).
- Legacy COA renumber `COA_OLD2NEW` not ported — seeds use post-renumber codes.

### Demo credentials (demo-grade — change before real use)

Reset 2026-11-25 (batch 5): admin/`Numera@2026nx` · nomsa/`Nomsa@2025` · thabo/`Thabo@2025` · pieter/`Pieter@2025`. Only admin has `must_change` cleared; a `reset-demo` + `seed` restores these. (Batch 2–4 passwords from previous sessions are gone with the reseed.)

## Batch 2 entry pointers

- Legacy sources to port first: customers/suppliers/inventory maintenance + transaction capture; `glJournalBase` (5533–5545) decides which posting rules each doc type uses; `TB_BASE` balances already became `opening_balance`.
- Recurring conventions in hand (see CLAUDE.md backend/Angular sections): pg DATE-as-string, `withHistory` normalization, zoneless CD (signals or `detectChanges()`), `logEv` on every mutation, `requireCan`, verbatim legacy strings.
- Validate each module page + its posting path in Playwright before starting the next one.
