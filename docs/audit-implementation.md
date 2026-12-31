# Amountly audit implementation

This change targets the December 2026 audit. Finding numbers below correspond to the original review of `392a68c`. The web changes and database scripts belong together.

## Rollout

The [web deployment](render-migration.md) uses Render PostgreSQL, Better Auth and PostgREST. Application SQL lives in `db/migrations`. Keep the Render UUID anchors and identity functions in the `auth` schema. Foreign keys and row policies depend on them.

Moving the SQL files requires no changes to an existing database. The fresh-install baseline omits the retired object storage bucket and its policies. Never replay the baseline on an existing installation. Apply only the missing changes below.

1. Rehearse against a disposable copy first. Take a recoverable database backup before applying database changes in a hosted environment.
2. Apply `db/migrations/20261230210000_workflow_consistency.sql` after the November workspace migrations. It adds filing versioning, private filing history, corrected quarter seeding and the invoice issue command with a public sender snapshot. Existing payments, older period dates and issued documents are preserved.
3. Apply [the financial reads migration](../db/migrations/20261231120000_financial_reads.sql) after workflow consistency. It requires PostgreSQL 15 or newer and UTF-8. Confirm PostgREST has refreshed its schema cache and the authenticated role can call `search_records`, `overview_totals`, `report_snapshot` and `review_snapshot`. Keep `amountly_private` outside the exposed schemas. The new app fails closed if these reads are missing.
4. For Render, reapply `ops/render/receipt-storage-quota.sql` as schema owner after the core tables and capture tables exist. This takes exclusive storage locks and recomputes usage. Plan for a brief interruption to uploads. Ensure the PostgREST schema cache recognizes the new invoice command before releasing the app.
5. Verify invoice issuance and PDF download, a direct receipt retry and a stale filing edit in a test workspace. Deploy the web version only with the database prerequisites in place. An application rollback can retain the additive tables and command. Earlier clients may still issue an invoice without recording sender details.
6. `ops/render/staged-receipts.sql` is an optional, read-only aggregate report for the schema owner. It counts direct uploads older than seven days without attachment evidence or a kept draft. It excludes legacy uploads and previously linked originals. It never removes files. Investigate candidate counts before considering any retention action.

## Phase 1 · Privacy and accuracy

| Findings | Behavior and regression coverage |
| --- | --- |
| 01 | Pending sign-out hides the workspace and persists one non-sensitive lock flag. Retry remains available while the session is live or unconfirmed. Auth tests cover failed requests, stale profile work and cross-tab revalidation. |
| 02 | Overview totals come from the workspace database. Only an explicit request shares selected month and currency aggregates. Incomplete reads suppress explanations. Provider configuration is checked before quota use. Tests include 101 rows, path-only receipts and no configured provider. |
| 03 | Reminder wording is local and editable. The invoice is fetched before drafting and rechecked before copying. A closed or superseded request cannot overwrite the next draft. No email is sent. |
| 05 | The shared draft calculator rejects missing descriptions and invalid numbers, rounds each line before tax and validates aggregate limits. Invoice, supplier bill and purchase order editors preserve manual lines when capture completes. |
| 06–07 | Overview separates current balances from monthly activity, respects currency and reversals, and exposes per-source retries. A failed read cannot contribute a zero to that source’s displayed total. Time entries use the saved week timezone. |
| 08–09 | Filing edits preserve status. Mark filed changes filing evidence only. Concurrent writes check the expected version. The ledger retains before and after filing and payment values without notes. Unreviewed years permit record management while estimates and automatic deadline creation remain gated. |
| 15 | Forms scroll inside the viewport with reachable footer actions. New invoices allow inline client creation. |

## Phase 2 · Shared rules and data access

- **04, 10–13** Verification asks for email again and never places it in a newly generated link. Free-text searches stay in memory. Legacy query links are accepted. Quarter coverage, export rows, missing categories, nullable expense edits and the solo review predicate now have explicit handling.
- **14** Workspace CSV, accountant packets, financial review and connected review tools each use one stable database call for the financial rows. Invoker permissions and row-level policies apply throughout the statement. Exports recheck authorization before releasing the file. Receipt bytes are fetched separately using owner-checked paths.
- **16, 23, 25** Bill links honor account capabilities. Overview reads totals grouped by currency and up to five recent expenses per currency. Global search returns 50 results plus a lookahead row and uses a cursor based on exact match, date, ID and record type. Pickers page through records with an ID tie-breaker. Invoice reads batch related payments. Narrow ChatGPT tools load only the requested domain. Payment indexing and category baselines avoid repeated scans.
- **24** Render retries reuse an owner-scoped upload ID for the selected file. The server compares bytes and type, then records first attachment in the expense transaction. A fresh file selection can allocate another ID. The legacy storage adapter keeps its previous behavior.

## Phase 3 · Everyday workflows

- **17–19** The header has one keyboard-accessible action menu. Creation links open editable drafts. The payment shortcut narrows the invoice list. Compact summaries, collapsible filters, labeled mobile rows, focus treatment and new light and dark colors support smaller screens.
- **20–22** Issued invoices retain approved public billing details for PDF and preview. Older invoices use the existing organization or Amountly fallback. Reports and exports have a direct destination. Settings shows supported currencies and available integrations. Signup explains password rules and the home page introduces the solo workflow.

## Phase 4 · Maintainability

- **26–29** The dashboard uses a separate calculation module and read service. Route-level loading and error views provide recovery. The Pages API document handlers share authenticated client selection. The browser adapter exposes a narrower surface. Eight unused prototype components and the unused global query provider were removed. The existing advanced routes remain available behind their previous visibility rules.
- **Verification** Run `npm run check` from the repository root. The release gate covers both test formats, authorization, migrations, build, worker packaging and standalone invoice rendering under React 19. `npm run lint` is the repository’s TypeScript check. The optional external-stack integration scripts are separate.

## Verification boundaries

Initial browser checks used the isolated synthetic solo preview. At 320 and 390 pixels, the client form was scrollable and the pricing error appeared in the invoice draft. Tablet and desktop checks covered search, the sidebar, dark mode, the three-item review queue, 2027 records and accountant export discovery.

The authenticated in-app browser run used a local Next.js server with the Render backend and synthetic records. The first search returned 53 expenses across pages of 50 and 3. The Render-only rerun also matched a draft invoice and returned 54 records across two pages. Invoice issuance required a billing name, survived a reload and produced a downloadable PDF. Overview showed USD 70 outstanding, USD 530 in expenses and 53 expenses to review. Logout returned to sign-in and the password reset form loaded.

The Render Docker image also passed HTTP checks for search, overview, receipt retries, stale filing edits and invoice PDFs. `tests/render-improvements-local.ts` uses `pdftotext` to verify that an issued PDF includes the public billing name and omits the login email. Another account received HTTP 404 for the same document.

Run `npm run test:render` for the full local integration suite, including financial review and release workflows. Receipt access expires with the authenticated session. An imported URL without a private receipt path is reported as unsupported in accountant packets. All integration runs used disposable local data. Hosted migrations, live email delivery, external AI calls and production latency remain outside these checks.

## Follow-up verification

- `node tests/security-db.cjs --financial-reads` creates a disposable cluster. The two-connection check holds the payment table while a report starts, commits a payment and expense together and checks that both appear only on the next read. The same fixture covers role boundaries, reversed payments, bill due dates, rejected expenses, tied dates, exact matches and review limits.
- The local scaling check seeds 0, 200, 201, 500, 501 and 5,000 matching expenses. Each first page used a single search call. With 5,000 matches the first page returned about 10 KB in 58–81 ms over the local PostgreSQL socket across local runs. This excludes HTTP, browser rendering and hosted latency. Substring matching can still scan the eligible rows. Individual editing lists retain their existing local filters.
- In an isolated checkout without environment files, run `PREVIEW_HISTORY=1 node tests/improvements-preview.cjs`. The optional 52-row CAD fixture exercises paging alongside USD records. The preview runs the search and overview functions against synthetic views. The database suite checks the real schema and policies.
- The release check renders an invoice using the standalone Pages bundle and its traced renderer. Only local synthetic records were used. Live provider calls, hosted migration and deployment remain separate operations.
