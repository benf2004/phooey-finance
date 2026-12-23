# Budget planning upgrade

## Before enabling automatic funding

1. Back up one synthetic household with legacy targets and one with no plan. Record each household’s revision, period boundaries, account balances, target amounts, rollover, overrides and tracker balances.
2. Configure the Budget Worker with the string variable `BUDGET_PAUSE_AUTOFUNDING` set to `"1"` during rehearsal. This pauses new automatic reservations after imports, bank refreshes and cron. Manual funding, scheduled payments and ordinary writes remain available.
3. Upgrade every reader and writer for a household together, including its queue consumer and scheduler. Avoid routing the same D1 database to old and new builds concurrently. A previous Worker can reject the new record collections.
4. Compare the Budget screen, reports, transaction register and MCP for the same household period. Check group membership, separate outside spending, refunds and protected cash. Rehearse an interrupted import, a repeated funding decision, a v1 merge and a v2 replacement. Repeat on standalone, suite and an isolated hosted fixture.
5. Remove the pause variable only after the comparisons and recovery checks pass. Its absence enables automatic funding on configured envelopes. The next successful visit can process missed dates from the stored checkpoint. Recheck the first run for duplicate occurrences and unexpected cash changes.

## Data and replay

The existing D1 ledger stays at schema version 5. No new planning tables are required. The Worker stores limit names in the `budgets` collection alongside `envelopes`, `funding`, `allocations` and `reviews`. Limit metadata uses version 1. A target keeps its original ID and effective date, and an override keeps its ID and period. A limit may use an ID independent of its category.

A parent target stores optional subcategory amounts in `limits`. When existing limits join a parent, a dated `nest` event records their original IDs so corrections to earlier periods can recalculate rollover. Check that the opening rollover appears under both the parent and the affected subcategory but adds to the household total only once. Keep readers and writers on a version that understands these fields before saving or restoring nested limits.

Loading a compatible legacy plan derives its names in memory. The next successful revision-checked save writes the metadata. Unresolved overlaps leave the original records in place and prevent scheduled funding. An empty ledger gets no inferred limits. A legacy tracker needs explicit review before an opening allocation.

Automatic contributions use the household date and a per-envelope occurrence key. The scheduler processes at most 62 due-date groups per visit. A pending review stops further automatic allocations. Partial imports, active refreshes, stale or disconnected required bank feeds, and conflicting assignments defer funding. Cash assignments recheck job and bank state in the ledger write batch. After a stale revision, reload the household and review the latest amounts. Reuse a request key only for an exact retry.

## Restore or stop the rollout

Download a version 2 JSON backup from **Settings → Data**. Merge and replace accept raw exports and v1 or v2 backups. CSV and Excel carry transactions only. Merge preserves current household settings and retains existing limit names when the older file has no names. Choose between conflicting records in the preview. Replacement uses the file’s settings and financial records. The Owner must confirm the restore against the current revision.

A restore saves a recovery copy first, rotates the ledger generation, cancels old jobs and pauses bank connections. Verify balances, category assignments, funding sources and outstanding decisions before reconnecting. Clearing financial data also clears recovery copies, approvals, funding choices and the plan activation date. Household membership and bank credentials are outside portable backups.

If balances diverge, an occurrence repeats or household isolation fails, pause automatic funding and stop new writes and consumers for the affected deployment. Keep a compatible reader available. Save the current records and reconcile newer transactions and decisions before a data repair. A UI rollback should preserve the current ledger. An older reader is safe only on a database that still uses collections it recognizes.

## MCP

`budget:read` permits `budget_budgets` for category rows, `budget_named_budgets` for grouped limits and member IDs, `budget_envelopes` for current balances, and `budget_funding_reviews` for pending decisions. Amounts use integer minor units. `targets:write` still requires an eligible household role and approval for an unambiguous legacy target or override. Manage grouped limits, funding and decisions in the app. MCP cannot allocate cash.

## Local verification

Run from the repository root with the project dependencies installed. The integration scripts use disposable local Workers. The packaging check is a dry run.

```sh
npm run check:budget
npm run test:budget:integration
npm run test:budget:browser
node tests/budget-files-browser.mjs
npm --prefix budget run check:deploy
```

Record the tested revision, variants, comparison results and any unverified environments before rollout.
