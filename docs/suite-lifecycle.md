# Hosted account, gifts and closure

The suite portal owns identity, paid access and closure receipts. Finance and Invoicer keep separate databases per workspace, including in [shared groups](shared-products-runbook.md). Budget uses a different database for each household. Closing the hosted suite and deleting one Budget household are separate operations.

## Before releasing

1. Apply hosted control migrations through 0020, including the Budget registry tables even on installations where Budget is disabled.
2. Generate the hosted Worker configuration again. Confirm that each Finance slot has its own ledger and R2 bucket and that its private Invoicer service has the same slot namespace. The portal needs a binding per dedicated Finance slot or shared Finance group. A draining workspace blocks closure and an active closure blocks a switch. Completion quarantines both routes and removes scheduled work. The generated configuration records the Finance bucket name and whether Invoicer is assigned. Older deployments without these values keep closure pending.
3. Release the private identity adapter and Invoicer Worker together with the portal and workspace Workers. Keep the internal service hosts private. Deploy the Budget cleanup consumer and scheduled handlers before allowing closure. Verify billing notifications and gift Checkout with a Stripe test account before accepting payments.
4. Run the hosted lifecycle tests using disposable databases. These cover retry after a failed cleanup, repeated payment delivery, one gift claim, a stale preview and restored workspace data. The Melody adapter has its own fixture in the external identity build.

## Account actions

Open the shared account settings page to review sessions. A session identifies the product origin and expiry in UTC. It does not fingerprint a device. Signing out another session leaves the current browser session active. Sign out everywhere revokes every suite session.

Gift purchases default to off. After verifying Stripe Checkout and webhooks with a test account, set `"giftCheckout": true` in the private resource manifest, regenerate the hosted configuration and redeploy the portal. This sets `SUITE_GIFT_CHECKOUT` to `"true"` on the portal alone. Disabling purchases preserves payment reconciliation, code issuance and redemption.

The gift page offers a one-time $19 payment for 365 days of suite access. The recipient enters a single-use code. An existing subscriber needs to disable automatic renewal in the billing portal before redeeming so that the next renewal does not charge during the gift period. An open checkout must finish or expire first. The gift begins at the end of earned access or today, whichever is later. The gift covers all three apps even when the preceding subscription covered only Budget or only Finance and Invoicer. The code is shown only on issue. Replacing it invalidates the previous code.

Stripe Checkout creates the gift in payment mode. The portal verifies the session, amount, currency and payment status against the Stripe API before enabling code issuance. Unique payment IDs and checkout IDs prevent a second grant. A conditional update and database trigger apply the extension once. Subscription notifications preserve gifted access until its recorded end date. Review payment disputes and refunds with support. There is no automatic reversal of a redeemed gift.

## Closure

Open Account settings, then Close account. Review the products, household and people affected. Save a Finance backup, export invoices and choose Data under Budget settings to save the household backup. Download attachments separately. Enter the confirmation shown in the portal within ten minutes of signing in. The portal checks the current identity, billing revision, membership preview and one-use challenge again. Save any gift codes before closing.

The control transaction immediately revokes access and records a closure outside the product databases. It marks only the owned Budget household for retirement. Other households keep their records and other members. The closing user loses their memberships and grants there.

The portal processes these steps with a short database lease.

- Expire open subscription checkout sessions and verify the Stripe customer before cancelling a subscription. Retries read the current subscription status first. [Stripe documents subscription cancellation and pending invoice items](https://docs.stripe.com/api/subscriptions/cancel).
- Ask the assigned Finance Worker to verify the closure, owner, workspace ID, dedicated bucket and Invoicer namespace. Remove the workspace’s Invoicer rows, Finance records, stored provider credentials, OAuth authorization and private files. Unknown file prefixes or missing bindings keep the request pending. The Finance Worker never receives a Budget bucket for this operation.
- Remove the linked Melody credential through the private identity service, unlink social sign-ins, remove local authentication factors and scrub the suite profile. The user’s Google or Apple account and their external bank-feed subscriptions remain under the user’s control.
- Wait for the Budget consumer to confirm retirement. Keep the Finance slot quarantined against stale backups. The receipt page changes from pending to complete only after the stages succeed.

The scheduled portal job retries pending requests. Inspect aggregate counts by stage and attempts in the control database if jobs stall. Review bindings, outstanding job leases, provider health and Budget retirement status. Repair the failed dependency and allow the normal retry to continue. Never release a retired slot or bypass the closure guard. A misplaced binding requires review before deletion.

## Retention

The portal stores a non-identifying customer ID, a quarantined workspace assignment and a minimal completion record. The receipt cookie lasts 30 days. The scheduled job clears its stored hash 30 days after completion. Restoring a product database cannot re-enable a closed account. Include the latest closure records when recovering the control plane. Do not restore a pre-closure control snapshot into service without reconciling those records.

Cloudflare D1 Time Travel can retain historical database versions for up to 30 days on Workers Paid and seven days on Workers Free. Private R2 objects are removed from active storage. Separate backups or exports held outside the deployment must follow their own retention process. See [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) and [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/).

Stripe may retain billing and payment information for financial and regulatory obligations. Its published retention terms do not specify one deletion window for every record. See [Stripe’s privacy policy, section 5](https://stripe.com/privacy).
