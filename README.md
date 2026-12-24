# Phooey monorepo

See [AGENTS.md](AGENTS.md) and [monorepo workflow](docs/monorepo.md) for the shared repository map and app-specific build/test commands. The canonical checkout contains Finance, Budget, Invoicer, Account, homepage and help center.

Track accounts, categorize transactions, and create invoices. Built with React, TypeScript, and Cloudflare Workers. Use the [hosted edition](https://getfinance.phooey.foo) or operate the [Account stack](docs/hosted-launch.md) with your own authentication.

**Legacy self-hosting is deprecated.** The Finance password, standalone Invoicer admin login and single-key bundles below remain available for development and existing operators. See [recovery and migration](docs/self-hosted.md) before upgrading.

[phooey! budget](apps/budget/README.md) runs on its own or alongside Finance and Invoicer at `/budget/`. Its ledger, bank connection and household members are separate. See the [suite upgrade and recovery guide](docs/budget.md) before enabling the third app.

## 1. Install

Install Node.js 24.11 or newer (`.nvmrc` is included), then clone the repository:

```sh
git clone https://github.com/benf2004/phooey-finance.git phooey
cd phooey
npm ci
npm --prefix apps/invoicer ci
npm --prefix apps/budget ci
```

## 2. Try the demo

```sh
npm run preview:demo
```

Open <http://127.0.0.1:5174/preview> to explore Budget, Finance, Invoicer and their public pages with sample data. No login is required. Edit transactions, try the savings envelopes and download a watermarked PDF from the public invoice editor.

The demo uses disposable local databases and runs independently of Cloudflare and your credentials. It uses local sample icons. See [Payees and logos](docs/payees.md) for optional brand search in a live workspace. Bank connections, uploads, imports, and background exports are unavailable. Stop it with Ctrl+C. Restarting resets the sample data.

For another port, use `PHOOEY_PREVIEW_PORT=5175 npm run preview:demo`.

## 3. Run your own local workspace

```sh
npm run setup:local
npm run migrate:self-hosted:local
npm run dev:self-hosted
```

Open the printed URL and sign in with `ADMIN_KEY` from `.dev.vars`. Open Invoicer from the sidebar, or visit `/invoicer/`.

Your data stays in local Cloudflare storage under `.wrangler/`. Restart the development command after frontend changes. The setup command preserves existing secrets; see the [upgrade notes](docs/self-hosted.md#existing-installations) if you already have an installation.

## 4. Add your first records

1. **Add an account.** Create a manual account in Accounts, or connect SimpleFIN in Settings → Connections and select the accounts to import. Classify connected accounts so balances appear correctly.
2. **Add transactions.** Enter them manually or upload a CSV in Settings → Data. See the [CSV format](docs/csv-import.md).
3. **Organize your spending.** Create categories, categorize transactions, and add rules to automate future imports.
4. **Create an invoice.** Open Invoicer, enter your business and customer details, add line items, and download the PDF.
5. **Back up your data.** Use Settings → Data for Finance exports and backups. See [backup and recovery](docs/operations.md) for deployment backups.

Optional: configure quarterly estimates using the [tax guide](docs/taxes.md), or connect an AI client using the [MCP guide](docs/mcp.md).

## Review transfers

In **Transactions**, open either entry and choose **Link matching transaction** near the top of its details. Search other accounts across all dates by description, date or amount. Choose **Select**, check both entries, then choose **Confirm link**. Open either side to see the other account or **Unlink transfer**.

To review multiple pairs, choose **Transactions → Transfer matches → Find a match**. You can also select one transaction in the list and choose **Find a match**, or check two rows and choose **Link transfer**. When adding a transfer, **Save and find a match** saves the first entry and opens the search for the other side.

For example, a $500 payment from checking and a $500 credit on your card can form one transfer. Both entries stay in their accounts. The payment is excluded from income and spending, and purchases on the card still count as expenses.

Phooey checks existing history and new bank, CSV and manual entries, including reviewed and categorized transactions. It automatically links equal and opposite amounts in the same currency across different accounts when they post within three days and each side has only one match. Multiple matches and recorded tax payments need review.

Check **Linked** after the first scan because a match can change past reports. **Unlink** restores the original types and categories when available. **Dismiss** rejects one suggestion. Phooey remembers both decisions, and you can still link the pair manually.

## Maintain an existing single-key deployment

These steps deploy Finance and Invoicer together. Use Workers Paid; Cloudflare hosting and optional SimpleFIN bank syncing have separate costs.

1. Sign in and create the resources:

   ```sh
   npx wrangler login
   npx wrangler d1 create phooey-finance
   npx wrangler d1 create invoicer
   npx wrangler r2 bucket create phooey-finance-files
   npx wrangler queues create phooey-finance-jobs
   ```

2. Edit `wrangler.self-hosted.jsonc`. Replace both placeholder database IDs with the returned IDs: `DB` is Finance and `INVOICER_DB` is Invoicer. Update resource names if you changed them, and set `SOURCE_URL` to your source repository.

3. Generate and upload production secrets:

   ```sh
   node scripts/setup-production.mjs
   npx wrangler secret bulk .private/production-secrets.json --config wrangler.self-hosted.jsonc
   ```

   Save the credentials from `.private/production-access.txt` in your password manager. Back up `ENCRYPTION_KEY`; existing bank connections need it. For an upgrade, keep your existing secrets.

4. Build, migrate both databases, and deploy:

   ```sh
   npm run deploy:self-hosted
   ```

5. Open the printed Worker URL and sign in with your production admin key.

6. In Cloudflare, add R2 lifecycle rules for the Finance bucket: delete `exports/` after one day and `sync/` after seven days. Keep `imports/` so failed imports can resume.

For custom domains, upgrades, and API access, see the [self-hosting guide](docs/self-hosted.md). To operate the commercial hosted edition, follow the [hosted deployment guide](docs/cloudflare-quickstart.md).

## Develop

For Finance-only development with frontend hot reload:

```sh
npm run setup:local
npm run db:migrate
npm run dev
```

Sign in with the local credentials in `.dev.vars`. Optionally run `npm run seed:demo` to add sample Finance records to the local database.

```sh
npm run check             # typecheck, build both editions, and run both test suites
npm run cf:types          # regenerate bindings after Cloudflare config changes
npm run preview:demo -- --check # verify demo APIs and PDF rendering
```

See [architecture](docs/architecture.md) for the project structure and [Invoicer's README](apps/invoicer/README.md) for standalone Invoicer development.

## License

[AGPL-3.0-only](LICENSE). Finance serves its source at `/source.tar.gz`, excluding secrets and data. [phooey! budget](apps/budget/README.md) links to the corresponding release on GitHub. See [standalone and bundled deployment](docs/budget.md) and [statement import and recovery](docs/budget-files.md).
