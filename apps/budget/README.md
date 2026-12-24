# phooey! budget

A Cloudflare budgeting app for individuals and shared households. The app uses the Finance repository's shared parsers and a dedicated Budget ledger. All amounts are integer minor units. The local sample is synthetic and resets on reload.

## Local setup

Use Node 24. From the repository root install dependencies with `npm ci` and `npm --prefix apps/budget ci`. Clone the complete release tree, including the root manifests and shared packages. Run `npm --prefix apps/budget run setup:local` to create `apps/budget/.dev.vars` with separate random keys. Keep these out of version control. Existing values are preserved. If you previously copied the example file, replace each blank value with a separate output from `openssl rand -hex 32`.

Run `npm --prefix apps/budget run db:migrate:local` and `npm --prefix apps/budget run dev`. Use the printed local URL. The Owner signs in with ADMIN_KEY. The sample budget opens at `/#demo/budget`. The optional Vite UI server expects a local API on port 8787. Use `npm --prefix apps/budget test` for fixtures and `npm --prefix apps/budget run test:integration` for the Worker rehearsal.

## Cloudflare

From the `budget/` directory, authenticate Wrangler and create three resources unique to this installation. Use private R2 storage with public access disabled.

```sh
npx wrangler d1 create phooey-budget --no-update-config
npx wrangler r2 bucket create phooey-budget-files
npx wrangler queues create phooey-budget-jobs
```

In a deployment checkout, set the new database ID in `apps/budget/wrangler.jsonc` and update any resource names you changed. Never put secrets in the configuration. Generate two different production values using `openssl rand -hex 32`, save them in a password manager and enter them at the prompts.

```sh
npx wrangler secret put ADMIN_KEY --config wrangler.jsonc --env=""
npx wrangler secret put BUDGET_SECRET --config wrangler.jsonc --env=""
npm run check:deploy
npm run deploy
```

The deployment command builds the client, applies remote migrations and publishes the Worker. Keep BUDGET_SECRET backed up securely. The scheduled trigger checks hourly. The Owner can choose two daily SimpleFIN sync hours in Connections, defaulting to 06:00 and 18:00 UTC. Configure R2 expiration for exports and stale sync staging, preserving unprocessed imports until they can be resumed. Run the migrations against the correct database before deploying. Confirm that owner login, sign-out, invitation and restore work in a non-production environment first.

Standalone and bundled installations require no hosted subscription. The Owner can connect one SimpleFIN feed, billed separately. See [bank access](../../docs/budget.md#bank-access) before enabling sync. Recipients of a local invitation should keep the link private and save their new access key securely. Treat a local link as a one-time credential. Only hosted invitations verify email ownership.

The GitHub source link provides code. Back up financial data separately. Export from the Owner account for a portable copy of your records. Keep a database backup, private R2 files, and the original secrets separately. A portable export does not include credentials or attachments. Disable all schedules and queue delivery before rehearsing a restore. Verify household IDs, totals, access and sync state before reconnecting. Household deletion removes the active data and retires its assignment. Use new resources for a replacement household.


## Explore the household

**Dashboard** opens at `#budget`. **Budget** keeps the existing `#plan` link. Use **Organize** for categories, payees, rules and tags. A category move takes effect at the start of the selected period.

In **Reports**, choose **This month**, **Last month**, **This quarter**, **This year**, or **Custom**. The presets follow the household’s calendar, even if you budget weekly. Custom includes both dates. Clearing filters keeps the date range. Forecasts start today when the range includes today, or on the nearest selected date.

In **Reports → Net worth**, switch the chart to **Cash balance** to see cash by period. When you add or import posted transactions before an account’s first recorded balance, Budget works backward to the day before the earliest entry. For example, a $50 purchase before a $900 opening balance implies $950 before the purchase if there were no other transactions. Missing entries can affect the estimates. Pending entries stay out, and recorded balances stay fixed.

In **Assets & debt**, select a date to see the accounts, assets and loans behind net worth. Open **Prices & rates** to review dated values and preview a price file. The **Growth & retirement** calculator uses the selected balance and leaves the ledger unchanged.

Under **Settings → Data**, download an empty CSV or Excel template. Enter expenses as negative amounts and income as positive amounts. Leave Account blank to use the import selection, or enter another active account’s name. Review the matched columns, duplicates and errors before importing.

## Plan a household budget

Open **Budget → Set up budget** after adding an account or importing transactions. Choose the period and included accounts. Select one or more categories, enter a limit for each and choose **Repeats**. Review the totals and save the limits together. Use **New limit** to add more categories later.

**Subcategory limits** fit inside their parent. Choose individual categories or use **Select all subcategories**. For example, set Food to $600 and Dining out to $200. Spending $500 on groceries leaves $100 available for dining. The $200 cap never sets money aside. Each purchase counts once toward the household total.

When you select a parent, the form brings in existing subcategory limits for review. Check the amounts before saving. If Dining out brings $30 of rollover into Food, the period starts with $630 available for Food and up to $230 for Dining out. The budget counts the $30 once. Earlier periods stay intact.

Select a limit amount for a temporary or continuing change. Open the category details and choose **Edit limit** to change subcategories or the rule. For **Reach a balance by date**, enter a **Deadline** on or after the start of the budget period. **Pause until** is optional.

Select the spent amount to inspect the matching purchases. A purchase outside the selected categories appears under **Outside budget** and still counts in Reports.

**Budget → Period & accounts** controls the household calendar, spending accounts and envelope funding accounts. **Move limit** reallocates unused spending capacity between limits. It never changes an account balance.

**Add envelope** sets aside cash for a goal. Pick the categories for purchases, an optional deadline and manual or automatic contributions. The household selects cash accounts and a rolling window for upcoming payments. Available cash always uses today, even when you browse an earlier period. Contributions reserve cash inside Budget. No bank transfer takes place.

If a group of contributions exceeds available cash, **Review funding** suggests amounts in deadline order. Change or skip individual amounts and confirm the group. Until then nothing in that group is reserved. Open an envelope to inspect its history, correct a contribution or release unused funds.

Existing spending targets keep their dates, carry and exceptions. Review any overlaps before automatic funding starts. Existing savings goals keep their previous progress for reference. Choose **Review goal** and explicitly confirm the opening amount, or keep a skipped goal in history.

See the [upgrade and recovery guide](docs/planning-upgrade.md) before updating a running installation.

## Link a transfer

Open either posted entry in **Transactions** and choose **Link the other side**. You can use it even if you already marked that entry as a transfer. Search by account, amount, date or description. Check both sides and choose **Link transfer**.

The two entries stay in their accounts. Budget excludes the pair from income and spending. Open either side of a matched pair to **Change match** or **Unlink transfer**. Unlinking restores the saved types and categories.

For a shared bill or grant reimbursement, choose **Split and link**. Select up to 30 other posted payments in the same currency and adjust how much each contributes. Confirm any remainder on the starting transaction. Account balances use the full amounts, while spending and income include only the remainders. Open any member and choose **Unlink all** to restore the original entries.

## Data and recovery

In Settings → Data, import statements, review possible duplicates, undo completed imports or export transactions by date and account. The Owner can download a versioned JSON backup, preview changes and merge or replace a household. See the [file reference](../../docs/budget-files.md) for formats and limits.

## Publishing a build

Set `VITE_BUDGET_SOURCE_URL` before building. Use the public URL for the deployed revision of your complete repository, including `packages/`, migrations, build scripts and licenses. Verify that an anonymous user can download and build it. Every Budget build serves `LICENSE.txt`. The sign-in and settings pages link to source on GitHub. The [suite instructions](../../docs/budget.md) cover deployment alongside Finance and Invoicer.
