# Self-host Phooey

Self-hosting means you run the app and look after its data, access keys and backups. You can try it on your computer first. You don't need a Phooey subscription or a bank connection.

| What do you want to do? | Where to start |
| --- | --- |
| Try Phooey with sample data that resets | [Install the tools](#install-the-tools), then [run the demo](../README.md#2-try-the-demo) |
| Save records on this computer | [Install the tools](#install-the-tools), then [run locally](#run-on-your-computer) |
| Open a household budget from multiple devices | [Install the tools](#install-the-tools), then [set up Cloudflare](#before-going-online) |
| Operate the legacy Finance and Invoicer bundle | [Cloudflare setup](#finance-and-invoicer-on-cloudflare) or [update an existing installation](#existing-installations) |
| Add Budget to an existing two-app site | [Upgrade to the three-app suite](budget.md#upgrade-a-self-hosted-suite) |

**Who can sign in?** Budget supports one Owner and invited household members. The Finance password, standalone Invoicer admin login and shared key in both bundles are **deprecated**. Use them only for local development or to maintain an existing setup. For a service with individual Finance and Invoicer accounts, see the advanced [Account deployment guide](hosted-launch.md). The production launcher targets Phooey domains.

## Install the tools

1. On **Mac**, open Terminal with Spotlight. On **Linux**, open Terminal. On **Windows**, set up [Ubuntu in WSL](https://learn.microsoft.com/en-us/windows/wsl/install) and use its terminal for every step. The build scripts use Unix shell commands.
2. Install [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) version 24.11 or newer. On Windows, install both inside Ubuntu. Node includes npm, which installs the software Phooey needs.
3. Copy **one line at a time** into the terminal and press Enter. Wait until you can type again before the next line. If a command fails, stop and [check the error](#troubleshooting).

```sh
git --version
node --version
npm --version
```

All three should print version numbers. For example, `v24.15.0` works for Node.

### Download Phooey

These commands create a folder named `phooey` in your home folder. If you already cloned this repository, open a terminal in its top folder and start at `npm ci`.

```sh
cd ~
git clone https://github.com/benf2004/phooey-finance.git phooey
cd phooey
npm ci
npm --prefix apps/budget ci
npm --prefix apps/invoicer ci
```

**Check your location.** Type `ls`. You should see `apps`, `packages` and `package.json`. This is the top folder. In a new terminal, type `cd ~/phooey` to return.

You can now [run locally](#run-on-your-computer) or skip to [Cloudflare setup](#before-going-online).

## Run on your computer

First [install the tools and download Phooey](#install-the-tools). The local server saves data on this computer and needs no Cloudflare account. Use test records first and keep the server off the public internet.

### 1. Choose one set of commands

The first command creates your keys. The second sets up database tables, a step called a *migration*. If asked to apply local migrations, confirm each one. The last command builds and starts the app.

**Budget only**

```sh
npm --prefix apps/budget run setup:local
npm --prefix apps/budget run db:migrate:local
npm --prefix apps/budget run dev
```

**Finance and Invoicer**

```sh
npm run setup:local
npm run migrate:self-hosted:local
npm run dev:self-hosted
```

**All three apps**

```sh
npm run setup:suite
npm run migrate:suite:local
npm run dev:suite
```

### 2. Find your key and sign in

Wait for **Ready on** and open the address beside it, usually `http://localhost:8787`. Leave that terminal running. Open the `phooey` folder in a text editor such as [VS Code](https://code.visualstudio.com/). Find the file for your choice.

| Your choice | File to open | Where to sign in |
| --- | --- | --- |
| Budget only | `apps/budget/.dev.vars` | Choose **Sign in** and use **Access key**. |
| Finance and Invoicer | `.dev.vars` in the top folder | Use **Admin key** in Finance. Open Invoicer from the sidebar or add `/invoicer/` to the address. |
| All three | `.dev.vars` in the top folder | Follow the Finance steps. Add `/budget/` to the address and sign in separately with the same key. |

Find the line starting with `ADMIN_KEY=`. Copy **only the text between the quotes** and paste it in the sign-in field. Save it in a password manager. Keep the other keys private too. They protect stored data.

### 3. Check that your records stay saved

Add a manual account called **Test** in Budget or Finance. Refresh the page. The account should still be there. Invoicer has its own database, so try saving a draft there separately. Budget and Finance also keep separate records.

Press **Ctrl+C** in the terminal to stop the server. To restart, return to the same folder and run just the last command for your choice. The data lives in `apps/budget/.wrangler/` for Budget alone or `.wrangler/` for either bundle. Keep that folder and the matching `.dev.vars` file. [Make a backup](#back-up-your-data) before changing or removing the installation.

**You can stop here** if you only want local access. A Cloudflare installation starts empty. Deploying won't copy your local records or keys.

## Before going online

If you just ran a local server, stop it with **Ctrl+C**. These steps create resources in your Cloudflare account and can incur charges. Anyone can reach the sign-in page. Keep the key private.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), choose your account, open **Workers & Pages** and set up a [workers.dev address](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) if prompted. A Worker runs the app. Use [Workers Paid](https://developers.cloudflare.com/workers/platform/limits/) for the CPU limits in the supplied settings. Activate [R2 storage](https://developers.cloudflare.com/r2/get-started/) and review the charges before continuing.
2. In the `phooey` folder, sign in with Wrangler, Cloudflare's command-line tool installed by npm. Approve access in the browser, then check the account shown by the second command.

```sh
npx wrangler login
npx wrangler whoami
```

**Check the names before continuing.** Look up the Worker and storage names in your chosen section below. If a name is already in use, stop. For an existing installation, keep the original resources and keys. For a separate installation, choose unused names and match them in the commands and configuration. A deployment with an existing Worker name can replace that site.

Cloudflare **D1** stores records, **R2** stores files in a bucket, and a **queue** handles background jobs such as imports. Keep every bucket private. Leave names like `DB`, `FILES` and `JOBS` unchanged in the configuration. They tell Phooey how to find each service.

Continue with [Budget](#put-budget-online) or [Finance and Invoicer](#finance-and-invoicer-on-cloudflare).

## Put Budget online

For one household, complete [Install the tools](#install-the-tools) and [Before going online](#before-going-online) first. If Budget already holds your data, see [Existing installations](#existing-installations). To add Budget to a running Finance site, follow the [suite upgrade](budget.md#upgrade-a-self-hosted-suite) instead.

### 1. Create storage and a queue

Stay in the top `phooey` folder for every command. Check that the Worker name `phooey-budget` is available in your account.

```sh
npx wrangler d1 create phooey-budget --no-update-config
npx wrangler r2 bucket create phooey-budget-files --no-update-config
npx wrangler queues create phooey-budget-jobs
```

Copy the `database_id` printed by the D1 command. If you missed it, run `npx wrangler d1 list` and find `phooey-budget`.

### 2. Connect Budget to the database

Open `apps/budget/wrangler.jsonc` in your editor. Find `00000000-0000-0000-0000-000000000002` and replace just that value with your database ID. Keep the quotes and save. Check that the Worker name at the top is `phooey-budget`. If you renamed the queue, change both occurrences of its name.

For an unchanged copy of the public repository, run these lines in the same terminal to point Budget's source link at your version. Keep using this terminal through deployment. If you modified the code, use [your published revision](budget.md#promo-and-release-source) instead.

```sh
export VITE_BUDGET_SOURCE_URL="https://github.com/benf2004/phooey-finance/tree/$(git rev-parse HEAD)"
npm --prefix apps/budget run check:deploy
```

This builds and checks the package without publishing. Look for a successful dry run with the correct database, bucket and queue.

### 3. Save two new keys

Use your password manager to generate **two different random 64-character strings** of letters and numbers. Save one as `ADMIN_KEY` for Owner sign-in and the other as `BUDGET_SECRET` to protect bank connections. Keep a secure backup of both. Never reuse local keys or put secrets in `wrangler.jsonc`.

Run each command separately and paste the matching value **at the prompt**. Input may be hidden. If Wrangler offers to create a Worker, confirm only the expected new `phooey-budget` Worker. [Saving secrets](https://developers.cloudflare.com/workers/configuration/secrets/) changes the live Worker.

```sh
npx wrangler secret put ADMIN_KEY --config apps/budget/wrangler.jsonc --env=""
npx wrangler secret put BUDGET_SECRET --config apps/budget/wrangler.jsonc --env=""
```

### 4. Publish and check

This command builds Budget, updates its Cloudflare database and publishes the app. Keep `--prefix apps/budget` in the command so it targets Budget.

```sh
npm --prefix apps/budget run deploy
```

Confirm migrations only for your intended Budget database. When deployment finishes, bookmark the printed HTTPS address. You can close the terminal now.

1. Open the address, select **Sign in** and paste the online `ADMIN_KEY` into **Access key**.
2. Set the time zone and currency. Add a test account, sign out and sign back in. Confirm the account is still there and [download a backup](#back-up-your-data).
3. To invite someone, use **Settings → Household & sharing**. Send the one-time link privately and have them save their personal key. Anyone with the link can claim it before it expires. Never share the Owner key.

Keep the bucket private and [set file retention](budget-files.md#backups-and-recovery) for temporary files and backups. Preserve unfinished imports. See [your first household budget](budget.md#first-household) for spending limits and optional SimpleFIN bank sync, which is billed separately.

**Your Budget setup is complete.** Skip to [backups](#back-up-your-data) or [troubleshooting](#troubleshooting).

## Finance and Invoicer on Cloudflare

This section is for operators of the **deprecated single-key bundle**. One key gives full access to both apps. If you already have a live site, go to [Existing installations](#existing-installations) before running any commands. Use the following setup only for an empty, isolated installation.

Complete [Install the tools](#install-the-tools) and [Before going online](#before-going-online). Work in the top `phooey` folder throughout. Check that the Worker name `phooey-suite` is unused in your account.

### 1. Create two databases, a bucket and a queue

```sh
npx wrangler d1 create phooey-finance --no-update-config
npx wrangler d1 create invoicer --no-update-config
npx wrangler r2 bucket create phooey-finance-files --no-update-config
npx wrangler queues create phooey-finance-jobs
```

Save each `database_id` with its database name. Run `npx wrangler d1 list` to see them again.

### 2. Match the databases to the apps

Open **`wrangler.self-hosted.jsonc`**. Replace each placeholder inside the quotes beside `database_id`. Leave the `binding` names alone.

| Binding | Placeholder ends in | Paste the ID for |
| --- | --- | --- |
| `DB` | `0000` | `phooey-finance` |
| `INVOICER_DB` | `0001` | `invoicer` |

If you renamed the queue, update its name in both places. Point `SOURCE_URL` at your public repository if you use a fork. Save the file. **Keep secrets out of this file** because the build includes it in the public source download.

```sh
npm run build:self-hosted
npx wrangler deploy --dry-run --config wrangler.self-hosted.jsonc
```

Check that the dry run lists the two databases, bucket and queue you just created.

### 3. Create and save the online keys

```sh
node scripts/setup-production.mjs
```

Open `.private/production-secrets.json` in your editor away from screen sharing. Save **both values** in your password manager. `ADMIN_KEY` signs you in. `ENCRYPTION_KEY` lets Finance read existing bank connections. The separate `.private/production-access.txt` file contains only the sign-in key. If the script reports existing secrets, check which installation they belong to before continuing.

Upload the keys. Confirm creation only if the prompt names your intended new Worker.

```sh
npx wrangler secret bulk .private/production-secrets.json --config wrangler.self-hosted.jsonc
```

### 4. Publish and check both apps

```sh
npm run deploy:self-hosted
```

This builds both apps, updates both remote databases and publishes the Worker. Check the database names before confirming each migration. Open the printed HTTPS address and sign in with your online `ADMIN_KEY`. Visit `/invoicer/` on the same site. It should open without another login. Signing out of either app signs you out of both.

In Cloudflare, open **R2 → phooey-finance-files → Settings**. Add two [object lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) to delete temporary files. Limit each rule to its exact prefix. Delete `exports/` after **1 day** and `sync/` after **7 days**. Leave `imports/` intact so interrupted imports can resume. Never apply these rules to the entire bucket.

## Back up your data

- **Budget** — As Owner, go to **Settings → Data → JSON backup → Download backup**.
- **Finance** — Finish any imports, then choose **Settings → Data → Export & backup → Full backup**.
- **Invoicer** — Back up the separate Invoicer database. A Finance backup leaves out invoices, customers and invoice numbering.

For Invoicer in the **local two-app bundle**, run these commands from the top folder. They save a dated database copy in `.private`.

```sh
mkdir -p .private
npx wrangler d1 export INVOICER_DB --local --config wrangler.self-hosted.jsonc --output ".private/invoicer-$(date +%Y%m%d-%H%M%S).sql"
```

For **all three apps**, substitute `wrangler.suite.jsonc` for `wrangler.self-hosted.jsonc`. For **Cloudflare data**, verify the account and database first, then replace `--local` with `--remote`. Schedule [online exports](https://developers.cloudflare.com/d1/best-practices/import-export-data/) during a quiet period because they can temporarily block database requests.

Move the SQL file to secure storage outside the project folder. Protect it like a password because it includes customer details and session records.

Budget and Finance JSON backups omit credentials and attachments. For full recovery, keep separate copies of the databases, private files, configuration and keys. See [Budget recovery](budget.md#backup-restore-and-deletion) and [Finance recovery](operations.md) before restoring. Never upload `.dev.vars`, `.private/`, `.wrangler/` or backup files to GitHub.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `command not found` | Reopen the terminal and run the three version checks. On Windows, check them inside Ubuntu. |
| `package.json` missing or `Missing script` | Run `pwd` to see your folder. Use `cd ~/phooey` to return to the top folder, then retry. |
| The local page won't open | Leave the server running. Use the exact address after **Ready on**. If the port is busy, stop your previous server with Ctrl+C. |
| Can't find `.dev.vars` | Run `ls -a` in the folder shown in the key table. Dot files are hidden in many file browsers. On Mac, press Command+Shift+period in Finder. |
| The key is rejected | Check local versus online, then check the file for your app. Copy only the `ADMIN_KEY` value. In the suite, sign in to Budget separately. |
| `no such table` locally | Stop the server, repeat the migration command for your choice, then restart it. |
| Cloudflare reports a missing database or an existing name | Run `npx wrangler whoami` and `npx wrangler d1 list`. Compare the account, names and IDs with the correct configuration. Don't delete a resource to free its name. |
| Your records seem to be gone | Check the address, project folder and app first. The demo resets, and local data stays separate from Cloudflare. Stop before creating new keys or restoring over anything. |

## Existing installations

**Back up before updating.** Keep your working release, original configuration, credentials and a record of pending jobs. For standalone Budget, follow the [Budget upgrade checks](../apps/budget/docs/planning-upgrade.md). For all three apps, use the [suite instructions](budget.md#upgrade-a-self-hosted-suite). Both bundles default to the same Worker name. Deploying the two-app build over the suite removes the Budget route.

**Standalone Budget.** Keep the original Worker name, database ID, bucket, queue and secrets. After installing dependencies for the new version, check the account with `npx wrangler whoami`. Repeat the [source link and dry run](#2-connect-budget-to-the-database) for the new version, skip key creation, then [publish and check](#4-publish-and-check). Verify balances and household access.

**Finance and Invoicer.** Start from the top folder with the version you intend to deploy.

1. Keep the Worker name, routes, bucket, queue and both database IDs in `wrangler.self-hosted.jsonc`. Keep `ADMIN_KEY` and `ENCRYPTION_KEY`. Skip resource creation and secret generation. Older password-based local installations need a random `ADMIN_KEY` of at least 32 characters in the existing `.dev.vars`.
2. Install dependencies as above. Run `npm run check`, then repeat the [build and dry run](#2-match-the-databases-to-the-apps). Check `npx wrangler whoami` and compare both database IDs with `npx wrangler d1 list`.
3. When ready to update the live site, run `npm run deploy:self-hosted`. Check balances, invoice numbering, sign-in, sign-out and the last bank refresh. Rolling back the Worker code won't undo database migrations.

If combining standalone installations, reuse the original databases. Move Invoicer clients to the `/invoicer` prefix. Business API keys stay in its database. Reconnect Finance OAuth clients if the origin changes. When changing Worker names, disable the old scheduler and transfer queue ownership before enabling the replacement. Only one Worker should process jobs for a given database.

## Recovery and adoption

1. Retain your working release and configuration. The pre-migration reference revision is `b5494b8688cae2ea48a4306519b91b79738dbd00`. Keep encrypted backups of both D1s, private files, queue state, encryption keys and admin credentials.
2. Test recovery on isolated resources with delivery, schedules and external connections disabled. Confirm ownership before assigning a workspace. Never attach two live writers to the same data.
3. For adoption, provision Account and verify each [product identity and key](shared-products-runbook.md). Migrate scoped integrations, reauthorize any changed origins and test sessions, exports, files and rollback. Disable legacy user sign-in after verification. Keep internal service keys separate from browser credentials.

<details>
<summary>Features in the legacy bundle</summary>

The combined edition runs Finance at `/` and Invoicer at `/invoicer/` on one Cloudflare Worker. They share one `ADMIN_KEY` and browser session. No hosted subscription, Melody, social sign-in, email verification, passkeys, or account provisioning is required.

| App | Included features |
| --- | --- |
| Finance | Spreadsheet and table editing, inline row creation, calendars, accounts, categories, tags, rules, split transactions, transfers, attachments, reports, budgets, tax planning, bank sync with date selection and job progress, CSV import/export, backup/restore, preferences, and MCP |
| Invoicer | Multiple businesses, invoice editor and custom labels, templates, branding presets, logos, customers, PDF previews/downloads, invoice history and filters, draft/issue/payment/void/archive/restore/duplicate actions, REST API examples and reference, business-scoped API keys, and MCP |

Finance and Invoicer keep separate databases. Combining their access does not copy invoice payments into the Finance ledger. The native iPhone app's hosted sign-in flow is separate. Both self-hosted web apps work in mobile browsers.

</details>

## API and MCP

| Endpoint | Authentication |
| --- | --- |
| `/api/*` | Shared admin browser session |
| `/mcp` | Admin bearer key, scoped Finance token from Connections, or the existing MCP OAuth consent flow |
| `/invoicer/api/v1/*` | Admin session, admin bearer key, or business-scoped API key |
| `/invoicer/mcp` | Admin bearer key or business-scoped API key |

The same admin secret can authenticate both MCP endpoints with `Authorization: Bearer YOUR_ADMIN_KEY`. No additional login credentials are required. The optional MCP OAuth flow is integration authorization and does not require an external identity service. Scoped tokens remain available for limiting integrations to the access they need.

For Invoicer examples set `INVOICER_URL` to `https://YOUR-DOMAIN/invoicer`, including the prefix. API reference links, font loading, PDF previews and downloads stay on your installation. Standalone Invoicer can optionally show a Finance link by setting `VITE_FINANCE_URL` to your Finance URL when building.

## Key rotation and verification

To replace a lost admin key on the live **two-app** Worker, check the account and Worker name first. Run the command below from the top folder and enter a new random key at the prompt. Update your password manager and any private credential files.

```sh
npx wrangler secret put ADMIN_KEY --config wrangler.self-hosted.jsonc
```

Rotating the key invalidates the shared browser sessions and old admin bearer key. Revoke integration keys separately inside each app. Do not rotate `ENCRYPTION_KEY` as part of sign-in recovery. Existing bank connection data needs its original value.

```sh
npm run check
```

This checks the builds, types and tests across the repository. The bundle tests exercise real application handlers and SQLite migrations, shared sign-in/sign-out and key rotation, cross-origin protection, business isolation, PDF generation, prefixed assets/references and both MCP servers. The existing Miniflare integration tests also need permission to open local server ports.
