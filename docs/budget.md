# Operating phooey! budget

Budget is a separate app in this repository. It shares parsers, a few bank transport helpers, and the hosted account and subscription with Finance. It never copies Finance entries, invoice payments, business names, categories, or bank credentials. A Budget household has one planning currency, one shared calendar and one optional SimpleFIN connection. Everyone in the household sees its full financial history.

| Deployment | Address | Identity | Storage |
| --- | --- | --- | --- |
| [Standalone](../apps/budget/README.md) | Worker root | Local Owner and member keys | One household D1, private R2 and queue |
| Optional self-hosted suite | `/budget/` | Local Owner and member keys, separate Budget cookie | Dedicated Budget bindings in the suite Worker |
| Hosted | Configured Budget domain | Portal handoff and a Budget-only session | Shared private Budget Worker, one bound D1 per household, shared private R2 and queue |

## Local suite

For a first installation, see the [step-by-step guide](self-hosted.md#run-on-your-computer). It also covers [Budget alone on Cloudflare](self-hosted.md#put-budget-online).

Use Node 24.11 or newer and run the following from the repository root.

```sh
npm ci
npm --prefix apps/invoicer ci
npm --prefix apps/budget ci
npm run setup:suite
npm run migrate:suite:local
npm run dev:suite
```

Open the printed local address at `/budget/`. For a disposable example, use `/budget/#demo/budget`. Sign in with ADMIN_KEY from the root `.dev.vars` to work with local D1 instead. The setup command preserves existing keys and supplies missing ones. Do not use production keys locally. Access to Budget never gives an invited household member the suite administrator key.

### First household

1. Under Settings choose the time zone and planning currency. Add a checking account with an opening balance immediately before activity on its starting date. In Budget, use **Set up budget** to select the current period and included accounts. Check the next reset date.
2. If the category list is empty, choose **Use starter categories**. Select Food and its subcategory Groceries. Enter $200 for Food and $100 for Groceries. Save both limits, then add a $42.50 grocery expense. Reload and select the spent amount to see the purchase. Food should have $157.50 left, with up to $57.50 available for Groceries. Use **New limit** to add more categories to the same budget.
3. Enable rollover for limits that should carry positive balances. Choose whether to carry an overage as well. Set a one-time exception, including zero, or change the recurring rule. Clearing an exception restores the recurring amount. Corrections recalculate later periods.
4. Under Scheduled, choose a full amount when due or spread a bill over its remaining periods. Match the eventual payment to its occurrence. Use the Reports tables to check cash and savings. Only posted activity counts toward actual spending.
5. Import a small CSV first. Check dates, amount direction, invalid records and possible duplicates. If wanted, the Owner connects SimpleFIN separately, chooses which accounts to share, and checks the last successful refresh. Disconnecting keeps imported history. SimpleFIN has its own billing.
6. Under Settings → Household & sharing create a link for a Viewer or Editor and share it privately. Hosted links require the invited email. Local links can be redeemed by anyone who gets the link before expiry. They expire after 24 hours and work once. The recipient must save the new personal key. Revoke unused links and remove former members promptly.

For envelope funding, follow the [Budget walkthrough](../apps/budget/README.md#plan-a-household-budget). Review the [upgrade and recovery checks](../apps/budget/docs/planning-upgrade.md) before changing a live Worker.

## Upgrade a self-hosted suite

Use this section to add Budget at `/budget/` on an existing Finance and Invoicer site. The [single-key business login](self-hosted.md#finance-and-invoicer-on-cloudflare) is deprecated. If you only need Budget, use the [standalone setup](self-hosted.md#put-budget-online).

### 1. Save the working site settings

[Back up](self-hosted.md#back-up-your-data) both business databases, the Finance bucket and your keys. Keep the previous build and two-app configuration. Note the last invoice number, account balances and last bank refresh so you can compare them later.

Follow [Install the tools](self-hosted.md#install-the-tools) if needed. From the top `phooey` folder, run `npx wrangler whoami` and verify the Cloudflare account. Check that the three Budget names in step 2 are unused.

Open `wrangler.suite.jsonc` alongside your working `wrangler.self-hosted.jsonc`. Copy your Worker name, routes, Finance and Invoicer database IDs, Finance bucket and queue names, compatibility settings and custom settings into the matching fields in the suite file. Keep the suite's own `main`, Budget entries and both schedules. Using the same Worker keeps the existing `ADMIN_KEY` and `ENCRYPTION_KEY` in place. Keep secret values out of both files.

### 2. Give Budget separate storage

Run one command at a time. Keep the new R2 bucket private.

```sh
npx wrangler d1 create phooey-budget --no-update-config
npx wrangler r2 bucket create phooey-budget-files --no-update-config
npx wrangler queues create phooey-budget-jobs
```

In `wrangler.suite.jsonc`, replace the `database_id` ending in `0002` under `BUDGET_DB` with the new Budget ID. If you chose different names, update `bucket_name` under `BUDGET_FILES` and all three occurrences of `phooey-budget-jobs`. Save the file.

### 3. Check the build

For an unchanged copy of this repository, run the following lines in the same terminal. For a customized build, use [your own public source link](#promo-and-release-source) on the first line.

```sh
export VITE_BUDGET_SOURCE_URL="https://github.com/benf2004/phooey-finance/tree/$(git rev-parse HEAD)"
npm run build:suite
npx wrangler deploy --dry-run --config wrangler.suite.jsonc
```

Look for **three databases, two buckets and two queues**. Compare the names with your settings. Stop if anything is missing or unexpected.

### 4. Update the live site

Generate a new random 64-character value in a password manager and save it as `BUDGET_SECRET`. Run the next command and paste the value at the prompt. If Wrangler asks to create a Worker, cancel and recheck the account and Worker name.

```sh
npx wrangler secret put BUDGET_SECRET --config wrangler.suite.jsonc
```

Deploy to the same Worker. Check each database name before confirming migrations.

```sh
npm run deploy:suite
```

### 5. Verify all three apps

Open `/budget/` and sign in separately with the existing `ADMIN_KEY`. Try a purchase, report, export, guest invitation and sign-out. Compare the business ledger, invoice numbering and sync state with your notes. Check that both queues deliver jobs to the correct app.

If you need to disable Budget, stop new Budget jobs, drain or pause its queue consumer and redeploy the saved two-app configuration under the same Worker name. Preserve Budget storage and keys. Never run two scheduled Workers against the same data.

## Hosted rollout

The public portal handles identity, verification, additional factors and entitlement. The Budget Worker has no public route. It receives the control database, Budget databases, dedicated R2, queue and Budget secret. It checks the portal session audience, household membership, active Owner entitlement and database identity on each financial request. The ID and expected binding must agree with the assigned workspace. Expiry suspends access and sync. Renewal restores access to retained data. Household deletion is separate from cancellation.

Use the [existing launch guide](hosted-launch.md) and a private manifest. Leave `budgetOrigin` absent to operate only Finance and Invoicer. For the three-product deployment use a distinct HTTPS Budget origin and the suite app origin. Provide one unique `budgetDatabaseId` for each slot, alongside the existing Finance and Invoicer IDs. The example below shows the additional fields only. Do not overwrite the rest of the manifest.

```json
{
  "budgetOrigin": "https://budget.example.com",
  "budgetPromoOrigin": "https://getbudget.example.com",
  "slots": [
    {
      "id": "west",
      "budgetDatabaseId": "00000000-0000-4000-8000-000000000003"
    }
  ]
}
```

* Create `phooey-hosted-budget-files` with public access disabled and `phooey-hosted-budget-jobs` in the correct Cloudflare account. The launch helper expects these to exist. Make sure there is one consumer and no active test route. Use a separate account and isolated names for staging.
* Generate configs using `npm run hosted:configure -- <private-manifest> <output-directory>` with all IDs present. Check the Budget service, available Worker binding capacity, control migrations, portal origin and resource IDs. Build with `npm --prefix apps/budget run build:hosted`. Use `npx wrangler deploy --dry-run --config <output-directory>/budget.json` and the corresponding portal config to check packaging.
* For the existing production launch process, `npm run hosted:launch -- prepare` reads `.private/launch/resources.json`. If all Budget IDs are absent it prepares an independent key. Back up `.private/launch/budget-secret.json` separately. With preassigned IDs supply the original BUDGET_SECRET file before deployment. Do not generate a replacement over a live connection. The production deploy command requires the existing live provider configuration. Never use it to run a test pilot.
* After approval for production, `npm run hosted:launch -- deploy` can create missing D1 databases named `phooey-hosted-<slot>-budget`. It applies migrations, seeds the immutable ID, checks the result, deploys the private service and registers slots. Registration preserves existing and retired assignments. Check Budget through the portal using synthetic staging accounts before opening enrollment. A failed readiness check blocks checkout. Existing eligible subscribers get Budget on first open. Guests can join without a trial or an available business slot.
* Hosted Budget costs $10/year. Finance includes Invoicer for $15/year and can include Budget for $4/year more. See [hosted pricing configuration](hosted-launch.md#product-plans). Check the 30-day trial, renewal, replayed payment events, cancellation, recovery after expiry and existing subscriber access with test billing. Keep the pricing and privacy pages consistent with the enabled products.

### Promo and release source

The production launcher defaults to `https://getbudget.phooey.foo` for the public promo page. Set `budgetPromoOrigin` in the private manifest to override it. Reserve a separate hostname for the authenticated app. The promo handler serves the public landing page, stylesheet, local font and two brand assets only. It drops cookies and query strings before fetching assets. HTML is publicly cacheable for five minutes. Account and API requests do not work on this hostname.

Set `budgetSourceUrl` to `https://github.com/OWNER/REPO/tree/FULL_40_CHARACTER_COMMIT` for the complete public checkout. Use the identical value for `VITE_BUDGET_SOURCE_URL` on manual builds. The production launcher supplies it during the build and checks the public release before provisioning. If absent, it uses the current commit in the Finance GitHub repository. Update the pinned value for each later release. Keep every deployed revision available free of charge and test the source link in a signed-out browser. [AGPL section 13](https://opensource.org/license/agpl-3.0) covers access to the corresponding source for remote users. Build the public tree in an empty checkout, including the shared packages. Avoid deploying the Budget links until that tree is published.

### Bank access

In Settings → Connections, the Owner can connect SimpleFIN with a [Bridge setup token](https://bridge.simplefin.org/info/developers), choose accounts, pause sync or disconnect. Only share accounts you have permission to share. SimpleFIN bills separately. Preserve `BUDGET_SECRET` so Budget can read the encrypted connection.

The bank controls amounts, dates and balances. Disconnecting keeps imported transactions in Budget. Revoke access separately in SimpleFIN. When reconnecting, link each account to its existing Budget account to keep its history together.

Before activation, test with authorized nonproduction accounts. Check pending and posted amounts, setup tokens, revoked access, mapping conflicts, retry after a timeout and deletion during refresh. Automated tests use simulated responses.

### Hosted scheduling

Apply CONTROL migration `0019_budget_dispatch.sql` before the new hosted Budget Worker and its once-per-minute trigger. Keep the existing Budget queue and consumer. The once-per-minute trigger atomically selects up to 100 due active households, oldest first, for one [queue batch](https://developers.cloudflare.com/queues/platform/limits/). It still cleans the registry every ten minutes. The standalone scheduler is unchanged.

During dispatch and execution, `next_sync` is the lease deadline. A queued message must claim the current token before processing. The consumer rechecks owner access and the household database identity. Expired, duplicate or revoked messages cannot start another check. Successful maintenance schedules the next hourly check. A failed household retries after ten minutes. A lost batch or interrupted execution becomes eligible again after twenty minutes. An existing bank job uses its own retry policy.

Monitor oldest due age, queue delay, outstanding leases and `budget.schedule.failed` alongside sync lag. At 100 households per minute the dispatch limit is 6,000 checks per hour. Measure actual completion rates with representative staging data. Before rolling back to the older consumer, stop new dispatches and drain the maintenance messages. Let expired leases become due again. Keep CONTROL migration 0019 in place.

### Failure handling and capacity

An unexpected binding or disabled marker returns 503. Stop traffic to the affected household, compare the manifest to CONTROL and inspect the actual database identity. Never rewrite an ID to make a check pass. If the wrong records were attached, keep the route disabled and restore the correct binding. Do not assign a populated database to another Owner.

Monitor the `budget_capacity` and `budget_storage_failed` portal alerts. Alert on Worker events `budget.activation.failed`, `budget.schedule.failed`, `budget.cleanup.failed` and `budget.sync.overdue`. Inspect queue backlog, failed delivery and D1 scan volume alongside those events. Use the indexed scheduler and stage cleanup. Set an R2 lifecycle backstop for abandoned imports and sync snapshots that allows more than seven days for recovery. Keep browser tokens, bank credentials, provider responses, uploaded rows, amounts and merchant names out of operational logs.

If a job stops, check whether the member still has permission and whether the connection generation matches. Resume paused imports as the Owner. A completed row batch and its cursor commit together. Reconnect SimpleFIN only when appropriate and explicitly map existing accounts. An empty refresh and an unsuccessful refresh have different meanings.

## Backup, restore and deletion

See the [file reference](budget-files.md) for the application restore flow and retention. Owner JSON exports include the live ledger, observations, categories, rules, category limits and their history, bills, funding settings, envelopes, allocations and reviews. They exclude secrets, pending jobs and membership. They are portable data copies. Full service recovery requires the corresponding database and configuration.

1. Back up each D1, the hosted access registry, private files, binding manifest, migration versions and secrets. Keep secrets in a separate protected store. Set an explicit backup retention policy. Track the current D1 recovery window separately from retained exports.
2. Restore a single database to an isolated target. Block external calls, disable all schedules, pause queue consumers, and attach an empty private test bucket. Do not point a staging Worker at live CONTROL, bank or billing credentials.
3. Check the household ID, schema marker, latest commit revision, account balances, historical targets, net worth and current budget. Compare an Owner export with the restored ledger. Reconcile membership with current revocations and entitlement. Invalidate old sessions and outstanding links. Quarantine stale jobs and provider credentials before resuming. A database restored from an old backup must never reinstate revoked access.
4. For a live recovery, reconcile newer valid writes and pending imports, verify the mapping through the running service and reconnect bank access if needed. Restore traffic first, then queue delivery and schedules. Monitor the first successful refresh. Avoid reverting financial changes as a side effect of an application rollback.
5. Deletion revokes access and marks the assignment as deleting before clearing active records and private files. The scheduled job retries interrupted cleanup. A retired slot stays unavailable. Backups may retain information until their retention window expires. Keep a deletion record outside restored data and honor it before any restore.

## Release rehearsal

Run the checks on a clean checkout, then test standalone Budget from the public source tree and the bundled suite from the Finance archive. The browser test uses Playwright with installed Chrome and temporary local Workers with synthetic records. Set BUDGET_WEBKIT=1 to use a matching Playwright WebKit installation.

```sh
npm run check
npm run test:budget:integration
npm run test:budget:browser
npm --prefix apps/budget run check:deploy
npm --prefix apps/invoicer run check:deploy
npm --prefix apps/invoicer run test:integration
npm audit --omit=dev --audit-level=high
npm --prefix apps/invoicer audit --omit=dev --audit-level=high
npm --prefix apps/budget audit --omit=dev --audit-level=high
```

Check UI responsiveness and keyboard access on phone and desktop. Before public release, run an isolated Cloudflare pilot with an existing subscriber, a new subscriber, an Editor and a Viewer. Include a real period boundary, corrections, account selection and a refresh. Measure Worker CPU, D1 rows read and written, queue retries, file usage and request volume for small and large households. Recheck capacity and annualized cost against the $10 standalone price and the $4 incremental price with Finance. The current client loads the household ledger and recalculates from the source records. Benchmark larger histories before assuming the same performance at scale.

## Budget operations

- [Assistant connections and OAuth](budget-assistants.md) covers endpoints, expiration, permissions and bulk edits.
- [Files and recovery](budget-files.md) covers safe imports, the optional local Money converter and portable backups.
- [Account lifecycle](suite-lifecycle.md) covers session revocation, gift redemption and permanent suite closure.

Set optional Budget Worker secrets `RESEND_API_KEY` and `RESEND_SENDER_ADDRESS` for hosted email. Use a verified sender. Invitations are emailed only when the owner selects email delivery. Recipients can still use a single-use private link. Scheduled email reminders are opt-in, use the verified suite address and contain a reminder count without amounts or merchant names. Browser alerts work while Budget is open and follow personal in-app choices. Standalone installations keep in-app and browser reminders.

Budget migrations 0003–0006 preserve existing connection identities and introduce an indexed, versioned ledger. Back up every household and the separate control database before upgrading. The first authorized load copies at most 50 pages of 500 old records, with a cursor committed after each page. Retry an interrupted upgrade to resume. A large replacement stages a separate generation and verifies counts and signed totals before publishing it. Only the active generation is readable. Never change the household identity marker as part of an upgrade.

Settings → Danger zone separates three actions. Clearing data keeps the household, roles and reusable classifications while removing financial history, plans, bank connections and recovery points. Deleting a household retires only its assignment. Closing the suite takes place in the shared portal and affects owned records across all three products. Keep exports in a private location before any destructive action.

Dashboard layout, presentation, account defaults and spreadsheet preferences are scoped to the current user and household in this browser. Household plans and saved report pivots are shared. A named bank or brokerage balance replaced by a linked holding is counted once. The consolidated value in Assets & debt uses dated rates and shows gaps when a price is missing. Currency-specific reports retain the original ledger currency. ECB observations are estimates. A manual rate or quote remains in force until removed. Price alerts use the instrument currency and a quote no older than seven days.
