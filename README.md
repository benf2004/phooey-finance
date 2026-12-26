# Phooey monorepo

Track accounts, categorize transactions, plan a household budget and create invoices. Use the [hosted edition](https://getfinance.phooey.foo) or run Phooey yourself.

## Self-hosting

**[Step-by-step self-hosting guide](docs/self-hosted.md)**

Follow the guide to install the tools, find your sign-in key, check that your records are saved and make a backup.

- [Run Phooey on your computer](docs/self-hosted.md#run-on-your-computer) without a Cloudflare account. Choose Budget, Finance with Invoicer, or all three.
- [Put Budget online](docs/self-hosted.md#put-budget-online) for one household using your own Cloudflare account.
- [Maintain Finance and Invoicer on Cloudflare](docs/self-hosted.md#finance-and-invoicer-on-cloudflare) or [upgrade an existing installation](docs/self-hosted.md#existing-installations). The Finance password, standalone Invoicer admin login and shared key in both bundles are deprecated. For a service with individual account sign-ins, see the [Account stack](docs/hosted-launch.md).

## Quick start

### 1. Install

Use Node.js 24.11 or newer and Git in a macOS, Linux or WSL terminal. [First time using the terminal?](docs/self-hosted.md#install-the-tools)

```sh
git clone https://github.com/benf2004/phooey-finance.git phooey
cd phooey
npm ci
npm --prefix apps/invoicer ci
npm --prefix apps/budget ci
```

### 2. Try the demo

```sh
npm run preview:demo
```

Open <http://127.0.0.1:5174/preview> to explore Budget, Finance, Invoicer and their public pages with sample data. No login is required. Edit transactions, try the savings envelopes and download a watermarked PDF from the public invoice editor.

The demo uses disposable local databases and runs independently of Cloudflare and your credentials. It uses local sample icons. See [Payees and logos](docs/payees.md) for optional brand search in a live workspace. Bank connections, uploads, imports, and background exports are unavailable. Stop it with Ctrl+C. Restarting resets the sample data.

For another port, use `PHOOEY_PREVIEW_PORT=5175 npm run preview:demo`.

### 3. Run your own local workspace

For Finance and Invoicer together, stop the demo with Ctrl+C and run the following commands. For [Budget alone or all three apps](docs/self-hosted.md#run-on-your-computer), use the corresponding commands in the guide instead.

```sh
npm run setup:local
npm run migrate:self-hosted:local
npm run dev:self-hosted
```

Open the printed URL and sign in with `ADMIN_KEY` from `.dev.vars`. Open Invoicer from the sidebar, or visit `/invoicer/`.

Your data stays in local Cloudflare storage under `.wrangler/`. Restart the development command after frontend changes. The setup command preserves existing secrets. See the [upgrade notes](docs/self-hosted.md#existing-installations) if you already have an installation.

### 4. Add your first records

1. **Add an account.** Create a manual account in Accounts, or connect SimpleFIN in Settings → Connections and select the accounts to import. Classify connected accounts so balances appear correctly.
2. **Add transactions.** Enter them manually or upload a CSV in Settings → Data. See the [CSV format](docs/csv-import.md).
3. **Organize your spending.** Create categories, categorize transactions, and add rules to automate future imports.
4. **Create an invoice.** Open Invoicer, enter your business and customer details, add line items, and download the PDF.
5. **Back up your data.** Use Settings → Data for Finance exports and backups. See [backup and recovery](docs/operations.md) for deployment backups.

Optional: configure quarterly estimates using the [tax guide](docs/taxes.md), or connect an AI client using the [MCP guide](docs/mcp.md).

## Review transfers

In **Transactions**, open either entry and choose **Link the other side** in its details. Search all accounts across all dates by description, date or amount. Choose **Select**, check both entries, then choose **Confirm link**. Open either side to see the matching entry or **Unlink transfer**.

To review multiple pairs, choose **Transactions → Transfer matches → Find a match**. You can also select one transaction in the list and choose **Find a match**, or check two rows and choose **Link transfer**. When adding a transfer, **Save and find a match** saves the first entry and opens the search for the other side.

You can manually link a deposit and a withdrawal of the same amount in one account, such as a dividend and its reinvestment. Finance keeps both records and excludes them from income and expenses.

For example, a $500 payment from checking and a $500 credit on your card can form one transfer. Both entries stay in their accounts. The payment is excluded from income and spending, and purchases on the card still count as expenses.

Phooey checks existing history and new bank, CSV and manual entries, including reviewed and categorized transactions. It automatically links equal and opposite amounts in the same currency across different accounts when they post within three days and each side has only one match. Multiple matches and recorded tax payments need review.

Check **Linked** after the first scan because a match can change past reports. **Unlink** restores the original types and categories when available. **Dismiss** rejects one suggestion. Phooey remembers both decisions, and you can still link the pair manually.

## Develop

See [AGENTS.md](AGENTS.md) and the [monorepo workflow](docs/monorepo.md) for the repository map and app-specific build and test commands. For the commercial hosted edition, see the [hosted deployment guide](docs/cloudflare-quickstart.md).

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
