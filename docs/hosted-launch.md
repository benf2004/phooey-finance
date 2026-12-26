# Hosted beta operations

For the existing Phooey Cloudflare account, start with the [three-step production launch](cloudflare-quickstart.md).

## Shared product rollout

Use the [shared product runbook](shared-products-runbook.md) for new capacity and any slot with a `shared` entry. Omit the individual hostname for new managed slots. Keep every existing origin intact. Apply CONTROL migration 0019 before deploying the new Budget scheduler. The dedicated instructions below apply to unmigrated slots. A managed slot's DB descriptors are for migrations only. Keep the private resource manifest, use the existing targets for the compatibility release and never use launch preparation to rediscover an installation.

## Product plans

Each marketing origin serves its own `/pricing/` page. Each page compares its base plan with the three-app bundle. Invoicer comes with Finance. Budget uses its own signup flow. Finance and the bundle link to account signup with the selected plan. Verify all three handoffs with the configured origins before rollout.

Use the existing private resource manifest and keep the corresponding launch provider inputs in sync. Set distinct fixed USD prices with an interval of one year. The gateway checks the selected price before opening Checkout. A missing standalone ID disables that checkout. Keep prior bundle IDs in `previousStripePrices` for renewal and cancellation events.

| Manifest key | Worker variable | Annual access |
| --- | --- | --- |
| `stripeBudgetPrice` | `STRIPE_BUDGET_PRICE` | $10 for Budget on installations with a Budget origin |
| `stripeFinancePrice` | `STRIPE_FINANCE_PRICE` | $15 for Finance and Invoicer |
| `stripePrice` | `STRIPE_PRICE` | Existing $19 price for all three apps |

Apply CONTROL migration `0020_product_plans.sql` after 0019. Release the updated account gateway, dedicated workspaces, shared groups and Budget service before enabling standalone checkouts. Older Finance workers treat any paid term as business access. Existing subscriptions and trials retain the bundle. A separate Budget login continues to use its sponsor’s entitlement. Each plan uses the existing paired storage assignment.

Keep general billing management limited to payment methods and cancellation. For existing paid Finance subscribers, the optional manifest key `stripeUpgradePortal` sets `STRIPE_UPGRADE_PORTAL` to a dedicated Stripe portal configuration ID. Allow the bundle price for [subscription update confirmation](https://docs.stripe.com/customer-management/portal-deep-links) and invoice prorations immediately. Leave this unset until tested. The gateway checks account ownership and Budget capacity before opening confirmation. Payment reconciliation controls access. New customers can choose the bundle at checkout without this setting.

Managed sync is unavailable. Do not create a sync line item. The quote counts distinct active Plaid Item IDs across the entire subscription. One or two cost $5/year total, then each additional Item costs $5/year. Customer-owned SimpleFIN remains independently billed.

## Updating production

Build the portal, workspace and Invoicer from the same clean checkout of the latest `origin/main`. Run `npm run check`, then `npm run build` and `npm --prefix apps/invoicer run build:hosted` to replace the self-hosted test assets with the hosted builds. Use that checkout for any Melody updates too.

Record the commit SHA in each deployment message. Check that `origin/main` still points to that SHA, that each Worker serves the intended version, and that Finance’s published `/source.tar.gz` matches its hosted build. For Budget, [configure the promo domain and public GitHub release](budget.md#promo-and-release-source). Test both source links and the demo without a signed-in session before announcing a release.

## Deployment model

The commercial portal and workspace Workers are separate from the personal deployment. The portal holds customer identity, subscription state, sign-in challenges, and the workspace registry in CONTROL. Each provisioned workspace has a distinct ledger D1 database, private R2 bucket, queue, hostname, and encryption key. The paid beta uses a pre-provisioned pool. A workspace is reserved before opening checkout. An occupied slot stays assigned on cancellation. Never assign an existing customer's ledger or bucket to another person. Provision additional empty slots as demand grows.

Each hosted app sends signed-out visitors from its root to its own public site. The **Sign in** links start the appropriate session on the app domain.

| App domain | Public site | Sign-in path |
| --- | --- | --- |
| finance.phooey.foo | getfinance.phooey.foo | `/cloud/start` |
| budget.phooey.foo | getbudget.phooey.foo | `/auth/login` |
| invoicer.phooey.foo | getinvoicer.phooey.foo | `/auth/login` |

Budget checks the session in the browser for HTML visits so that links such as `/#demo/budget` and household invitations stay on the app domain. The browser keeps these URL fragments out of HTTP requests.

The app domain finance.phooey.foo hosts sign-in, provider callbacks, account settings and billing. For signed-in users, the portal selects their assigned workspace and forwards requests through its private service binding while keeping the browser on the app domain. The workspace independently checks the app session, owner and subscription. Existing workspace API and mobile URLs remain available. Public invoice links are disabled. Send recipients a PDF instead. Invoicer has a private Worker and D1 database per workspace. Its service binding has no public route.

The release pins Melody Auth to commit `da208cd90545b7f5b42891d7e3dd83f91c5e984f`. The profile patch carries Apple’s verified-email claim and the underlying Google or Apple account ID into Finance. Reuse the same Google client and Apple Services ID when migrating existing customers. Finance matches the provider subject to the existing ledger. The upstream checkout and its MIT license are under `.private/launch/melody-source` after installation.

### Signup, account settings and password recovery

See the [sign-in pre-launch review](sign-in-review.md) for test coverage and outstanding device and provider checks. Release the portal and Melody overlay together. The new signup form exchanges the code for a one-use ticket before submitting a password.

For an existing installation, ship the Melody changes, apply CONTROL migrations through `0010_signup_profile.sql` in order, then update the workspace Workers and the portal together. The Melody client setup adds a unique index on non-social sign-in addresses, excluding deleted identities. If duplicate addresses prevent index creation, review those identities before retrying. Google and Apple identities can still share an address.

Signup requires the owner’s name. A business name is optional. For email signup, Melody sends a six-digit code before creating the password login. The code expires after five minutes or five attempts. Resending replaces the code for that signup. Step 1 verifies the address. Step 2 collects the owner’s name and password, with an optional business name. Changing the address discards the code, ticket and password. An existing customer can sign in and manage their password in Account settings. The Melody release applies `apps/account/hosted/melody/client.sql` to its own database for signup challenges and the two profile attributes. The portal saves the supplied details when creating the customer or claiming an invitation. New Google and Apple users complete their profile after the provider verifies their email.

The optional **Set up two-factor authentication next** checkbox opens setup after signup. Users can enroll an authenticator app or a passkey, or skip setup and continue to their original destination. Checking the box alone does not enable two-factor authentication.

Finance recognizes returning Google and Apple sign-ins by provider and account ID. If an unfamiliar social sign-in has a verified address already in use, choose **Sign in to review** and authenticate with the existing method. Linking is also available under **Account settings → Social accounts**. Review both identities and choose **Link account** or **Not now**. The portal requests an owner notification after a link or unlink succeeds. A verified first sign-in can still claim a pending complimentary invitation. Linking and unlinking require a recent sign-in and sign out other devices. Keep at least one password, linked social account or primary passkey.

Keep Melody private. Only the portal calls its account endpoint through the service binding. The portal verifies the current inbox before password changes and both inboxes before email changes. A first password adds a login to the same customer. Backup contacts have no authentication role. Password resets revoke existing Finance sessions using the identity returned by Melody.

## Set up a commercial environment

Start in Stripe test mode and a dedicated Cloudflare environment. Use Node 24.11+ and run npm ci and npm run check. The build bundles both Worker entry points. The default deployment command still targets the existing self-hosted edition.

1. Create the commercial D1 database named phooey-hosted-control. For each beta slot such as beta01, create D1 phooey-hosted-beta01-ledger, private R2 bucket phooey-hosted-beta01-files, and Queue phooey-hosted-beta01-jobs. Use verified custom hostnames distinct from the existing personal domain.
2. Deploy the dedicated Melody Auth Worker using the production quickstart. The portal reaches it through the MELODY service binding. Only the Finance app domain serves its sign-in UI. The portal completes the PKCE exchange through the private binding.
3. Configure the [product plans](#product-plans). Enable payment method updates and cancellation at period end in the customer portal. For Stripe Tax, configure registrations and product tax codes, then set automaticTax to true in the private manifest. Configure Stripe branding, business identity, receipt email, taxes that apply to the business, and support details. The bank service has no Stripe price in Phooey.
4. Create a new Invoicer D1 database for each slot. Build its private Worker assets with npm ci and npm run build:hosted inside invoicer. The ordinary npm run build there produces the standalone self-hosted edition.
5. Create a private resource manifest as below, then run npm run hosted:configure -- .private/hosted-resources.json. Generated configs contain resource IDs, origins, and public client IDs. Install runtime secrets separately.

```json
{
  "portalOrigin":"https://getfinance.phooey.foo",
  "appOrigin":"https://finance.phooey.foo",
  "melodyClient":"phooey-finance",
  "stripePrice":"your-existing-bundle-price-id",
  "stripeFinancePrice":"your-finance-price-id",
  "stripeBudgetPrice":"your-budget-price-id",
  "supportEmail":"your-real-support-mailbox@example.com",
  "controlDatabaseId":"your-control-database-uuid",
  "slots":[{"id":"beta01","origin":"https://beta01.books.example.com","databaseId":"your-ledger-database-uuid","invoiceDatabaseId":"your-invoice-database-uuid"}]
}
```

From the repository root, run the following with the generated configs. Use local flags or separate staging resources for rehearsals. Register a slot only after its bindings and migrations are ready.

```sh
npx wrangler d1 migrations apply CONTROL --remote --config .private/hosted/portal.json
npx wrangler d1 migrations apply DB --remote --config .private/hosted/beta01.json
npx wrangler d1 migrations apply DB --remote --config .private/hosted/beta01-invoicer.json
npx wrangler d1 execute CONTROL --remote --config .private/hosted/portal.json --file .private/hosted/register.sql
```

Install STRIPE_SECRET and STRIPE_WEBHOOK_SECRET on the portal. Install a separate base64 32-byte ENCRYPTION_KEY on each workspace. Generate a per-slot random secret with openssl rand -hex 32. Install the same value as ADMIN_KEY on its private Invoicer Worker and INVOICER_KEY on the matching Finance workspace Worker. Deploy the private Invoicer Worker first, then its workspace, then the portal. Use the generated configuration for every deployment. Moving finance.phooey.foo from an existing personal Worker requires an explicit domain cutover and an alternative address for the personal deployment.

For deprecated single-user Finance deployments, set ADMIN_KEY to a random secret of at least 32 characters. It takes precedence over the legacy password settings. Rotating the key invalidates existing Finance browser sessions. Set ENCRYPTION_KEY separately for bank credentials. Invoicer uses the same ADMIN_KEY convention when deployed independently.

The iPhone target is apps/finance/ios/PhooeyFinance.xcodeproj. Its system-browser sign-in uses a one-use code bound to the app's verifier and the subscriber's workspace. Choose an Apple development team and provision the bundle identifier before archiving. The app has no App Store listing until it is signed, submitted and released.

Point the Stripe webhook at `https://finance.phooey.foo/cloud/webhook` for checkout.session.completed, customer.subscription.created/updated/deleted, invoice.paid, and invoice.payment_failed. Use a separate signing secret per environment. Handlers verify the signed body and read the current subscription at Stripe. Repeated and out-of-order deliveries can be retried safely. Monitor failed webhook deliveries in Stripe.

## Release rehearsal

- Start a 30-day trial without a card. Verify that it ends without a charge and the account can subscribe later without a second trial. On another trial, add a test card through **Manage billing** and verify the selected annual term starts after payment. Check all three options, including direct API access to excluded products.
- Use two separate customer identities and independent provisioned slots. Check dashboard, workbook, attachments, exports, MCP tokens, background jobs, Google revocation, and subscription expiry. Complete a Stripe test renewal and cancellation. Verify support email delivery and provider-hosted recovery/passkey flows.
- Compare ledger totals, refunds, splits, excluded personal allocations, transfers, and quarterly estimates with the workbook. Try sorting, pasting, disconnecting Google, denying consent, and saving an obsolete revision. Check Apps Script quotas and try a 5,000-row institution export with realistic notes.
- Restore a staging workspace to a fresh ledger from its database backup and copy its private file bucket to a new private bucket. Restore its encryption key in protected configuration. Compare account totals, receipt bytes, and the tax profile before reconnecting providers. Use a separate staging control database and disable schedules during the rehearsal. A JSON export covers supported ledger records and excludes attachment binaries and provider credentials.
- Confirm the business operator name, refund process, sales tax handling, privacy terms, support address and deletion responsibilities before enabling live checkout. Handle a deletion request by verifying ownership, disconnecting providers, cancelling billing as appropriate, revoking all sessions and grants, and deleting that workspace's financial records and files. Record only the minimum details required for billing and the deletion receipt. Never reuse its populated resources.
- Alert on delayed feeds, repeated refresh failures, webhook delivery failures, and exhausted beta capacity. The Workers log fixed event names and slot labels. Set an optional OPS_ALERT_URL HTTPS webhook on portal and workspace Workers to deliver these operational alerts. Repeat alerts are limited to one per event and slot every six hours. Review failed jobs, last successful workbook refresh, Stripe event delivery, and support requests daily during the pilot. On a provider outage, preserve pending drafts, pause new sync attempts if appropriate, and resume with the existing revision/request key.

Run hosted/reports.sql against CONTROL to review activation and returns. Business milestones, recruitment materials and target economics are in business-launch.md. Verify live provider approvals, a real institution import with the owner's consent, and the public listing separately from local automated tests.

## Existing Tiller workbooks

The standalone connector at /business/tiller-connect/ is distributed with the public site. It uses an owner-created read-only Phooey token and Google Apps Script's native Sheets permissions. A copy of an existing Tiller Google Sheet retains the owner's dashboards, formula references, category tags and original tax assumptions. The connector source and manifest are in apps/finance/public/business/tiller-connect. Downloadable releases are packaged during the build. The setup page documents the cutover, mapping, supported AutoCat rules and optional daily trigger. No Marketplace listing is required for this installation.

## Dashboard preview

The hosted dashboard opens on Overview. Visitors can explore sample transactions, accounts, and categories at /dashboard-preview. Choose a total in Overview to inspect the contributing transactions. The public invoice editor runs on the Invoicer marketing origin at /demo/. Older /#editor links open the same demo. Both previews use sample data. For optional brand search setup, see [Payees and logos](payees.md).
