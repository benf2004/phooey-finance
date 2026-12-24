# Shared Workers for Finance and Invoicer

**Status — proposed migration plan.** Start with one private Finance Worker and one private Invoicer Worker for a small group of hosted workspaces. Keep each workspace's existing Finance D1, Invoicer D1, files, jobs and keys. Keep Budget's household model unchanged. No customer data needs to move between databases.

The goal is to deploy each product once per group and add customers without creating new application Workers. The tradeoff is that a routing error in a shared Worker could affect several customers. The rollout must prove that even swapped bindings, overlapping requests and delayed jobs cannot cross workspace boundaries.

## Target layout

```text
Existing app domains, account edge and legacy workspace URLs
                |
        Account gateway  ── CONTROL, Melody, billing
                |
                ├── Budget  ────────── household D1s (unchanged)
                |
                └── Finance group
                     ├── workspace A → Finance D1 A, bucket A, queue A, key A
                     ├── workspace B → Finance D1 B, bucket B, queue B, key B
                     └── private Invoicer group
                          ├── workspace A → Invoicer D1 A
                          └── workspace B → Invoicer D1 B
```

Keep [Account](../apps/account/src/worker.ts) as the only hosted gateway. Preserve the existing Account → Finance → Invoicer authorization path. Public Invoicer assets can go directly to a static-only entry point. Keep identity, billing, account edge, mail and Budget outside the migration. Bank provider changes are separate work.

Use the same product code for each group. A group is a bounded set of bindings deployed together. Start with one group and add another when a verified limit requires it. The number of databases, migrations and backup checks still grows with the customer count.

### How each operation finds its workspace

| Operation | Select a candidate | Verify before access |
| --- | --- | --- |
| Browser and mobile | Account session and assigned workspace, or an existing origin-bound handoff | Session audience, subject, owner, access period and applicable origin or one-use ticket checks |
| Finance MCP, token exchange and authenticated files | Unexpired credential digest in `mcp_routes` on the canonical host, or the original registered workspace host | Full credential and existing client, issuer, audience, scope and expiry rules in the ledger. Preserve revocation and strip browser cookies on credential-only routes. |
| Invoicer API and MCP | Workspace namespace in the existing key | Active owner, full key hash, business, scope and revocation in the selected invoice database |
| Queue and scheduler | Exact queue name or a claimed due task | Current assignment, active entitlement, authorized worker group and relevant task lease |
| Account closure | Workspace recorded in the leased CONTROL closure | Exact owner, stage, resource identities and internal service authorization, even after normal access was revoked |

## Implementation sequence

### 1. Capture current behavior and prepare a reversible release

- [ ] Extend [hosted fixtures](../tests/fixtures/hosted.ts) with two unrelated paying owners, a reviewer, a Budget-only login, an expired owner and an unassigned workspace. Deliberately reuse record IDs, invoice numbers, job IDs, filenames and idempotency keys across databases.
- [ ] Record expected results on the dedicated Workers for the tests below. Compare against those same fixtures on shared Workers. Capture error rates, latency, CPU, D1 reads, queue age and sync lag for comparison.
- [ ] Inventory each workspace's verified D1 IDs, origins, queue, bucket, key references, service targets and scheduled work from the private manifest and approved deployment records. Retain the old versions and recovery material. Verify a restore into isolated test resources. Never attach a test Worker to production data.
- [ ] Prove access to each existing Finance encryption key from approved private storage before moving that workspace. The [launcher](../scripts/launch-hosted.mjs) currently checks that the deployed secret exists. That check cannot recover its value. If recovery fails, keep the workspace dedicated until a separate key migration is rehearsed.

**Exit condition:** A fresh synthetic installation can reproduce the current behavior and run the rollback rehearsal without live credentials.

### 2. Bind each operation to one workspace

Follow Budget's [binding selection](../apps/budget/src/server/access.ts) and [database identity check](../apps/budget/src/server/storage.ts). Keep Finance ownership independent of household membership.

- [ ] Add a versioned routing table in [CONTROL](../apps/account/hosted/migrations) keyed by workspace ID and product. Store the selected group, route generation, state and expected resource identities. Keep the existing workspace owner and origin authoritative. Allow explicit dedicated, draining, shared and quarantined states. Initialize existing workspaces as dedicated. Unknown or inconsistent routes stop the operation.
- [ ] Add a single identity row to each hosted [Finance](../apps/finance/migrations) and [Invoicer](../apps/invoicer/migrations) database containing product, workspace ID, resource ID and schema version. Populate it through the independently verified migration target before enabling shared routing. Refuse conflicting values. Preserve identity through user resets and restores, and verify it again after recovery. Never initialize it from incoming traffic.
- [ ] Implement one routing helper for [browser and mobile](../apps/account/src/worker.ts), [MCP and OAuth](../apps/account/src/mcp.ts), [Invoicer](../apps/account/src/invoicer-domain.ts) and [closure](../apps/account/src/closure.ts). Use a private service entry point with explicit workspace, generation and operation arguments. Strip caller-supplied routing fields. Keep the original URL and authentication material required by that operation. Disable public routes, previews and workers.dev access on shared product services.
- [ ] In each service, verify the assignment and operation-specific authority, match the expected group and generation, then verify the selected D1 identity before product queries. Where a credential lives in D1, select and verify the candidate database first, then authenticate the full credential there before business access. Never search other databases on failure.
- [ ] Construct a fresh, allowlisted environment per request, queue batch or scheduled task. Supply only the selected product bindings and required shared services. Never mutate the shared environment, cache an active tenant globally or pass the complete binding map into product handlers. Capture the same scoped context for deferred work.

**Exit condition:** Wrong product, wrong database, missing key, unknown route and stale generation all fail closed. Authorization failures reveal no other workspace's existence or records. Log only operation, opaque route reference, version and result.

### 3. Move Invoicer first

- [ ] Keep the dedicated Finance Worker as the caller while changing its [invoice forwarder](../apps/account/src/invoicer.ts) to use the private shared Invoicer entry point. Use the Invoicer routing row to reverse this move independently of Finance. Reserve the existing service key for internal requests. Reject an externally supplied service key even when it matches.
- [ ] Supply the selected `DB`, `KEY_NAMESPACE`, `BUNDLE_PREFIX`, `PUBLIC_ORIGIN`, assets and existing per-workspace service key to the [Invoicer handler](../apps/invoicer/src/worker/index.ts). Preserve the service key pairing between Finance's `INVOICER_KEY` and Invoicer's `ADMIN_KEY`. Never substitute a group-wide admin credential.
- [ ] Keep browser handoffs, cookie audiences, origin checks, legacy paths, business selection, PDF assets and API/MCP URLs intact. A `phinv_` prefix only selects a candidate. Keep [full key, revocation, business and scope checks](../apps/invoicer/src/worker/auth.ts). Keep public invoice links disabled and public asset routing restricted to the current allowlist. Remove the dependency on the first workspace for shared assets.

**Exit condition:** Existing keys and sessions work without reissue. Create, retry, issue and render invoices in both synthetic businesses. Verify numbering, settings, attachments, PDF branding and deletion stay isolated. Roll one workspace back while the other remains shared.

### 4. Move Finance and its background work together

- [ ] Extract the existing workspace handling from [the gateway module](../apps/account/src/worker.ts) into a reusable hosted handler. Give the shared service an explicit entry point so a missing `WORKSPACE_ID` can never invoke portal behavior. Keep the existing [Finance server](../apps/finance/src/server/index.ts) operating on one scoped environment.
- [ ] Preserve each original `ENCRYPTION_KEY`, invoice key, R2 bucket, queue, MCP routing context and workspace origin. Keep secrets in private bindings. Match keys against independently provisioned fingerprints before use. Verify existing encrypted connections can be read without rotating credentials or logging plaintext.
- [ ] Add a private bucket identity marker and check it before file operations. Ship marker-aware [reset cleanup](../apps/finance/src/server/reset.ts) and [closure](../apps/account/src/closure.ts) to **both** old and new versions before writing markers. Preserve the marker, validate allowed prefixes, stop on unexpected objects and ensure pagination terminates even when the marker remains. Test delayed cleanup against newer uploads.
- [ ] Keep the existing dedicated queue names and `{ jobId }` messages. Resolve each batch from the runtime's [queue name](https://developers.cloudflare.com/queues/configuration/javascript-apis/#messagebatch) using an exact, unique mapping. Verify current consumer ownership and workspace state before job lookup. Bind follow-up sends to that same queue. On a temporary routing failure, retry with bounded backoff and alert. Reconcile undelivered jobs from D1 before resuming.
- [ ] Replace per-workspace cron triggers with a bounded scheduler per group. Track due time and a conditional lease per workspace and task. Preserve the two daily sync and health-check schedules, job recovery, transfer scans, attachment cleanup and milestone reporting. Spread work across batches and prevent an error in one workspace from blocking others. Keep portal maintenance on the portal.
- [ ] Route historical workspace origins through the same verified dispatcher. Use exact registered origins as hints and recheck credentials. Where a workers.dev address is tied to the old Worker name, retain a minimal forwarding Worker without data bindings, queue consumers or schedules until the URL can retire. Count these exceptions in capacity estimates.

**Exit condition:** Existing mobile sessions, bank connections, MCP grants, downloads, exports and pending jobs survive a switch in each direction. Exactly one scheduler and one queue consumer own a given workspace's work at a time.

### 5. Update provisioning and release tooling

- [ ] Extend [configuration generation](../scripts/configure-hosted.mjs), [release orchestration](../scripts/launch-hosted.mjs) and [MCP route backfill](../scripts/backfill-mcp-routes.mjs) for mixed dedicated and shared assignments. Generate per-group runtime configs and explicit per-database migration targets. Retain the verified private manifest and stable IDs. Never run launch preparation to rediscover an installation.
- [ ] Reject duplicate IDs, normalized binding collisions, wrong-product resources, reused buckets or queues, missing secrets, mismatched asset targets and over-capacity groups. Count bindings, text variables, secrets, service calls, triggers and scheduled throughput. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) include a combined 128 text variables and secrets per paid Worker. With two secrets per Finance workspace, budget for fewer than 64 workspaces per group before other constraints. Set the actual cap from generated configs and staging results.
- [ ] Keep [reservation](../apps/account/src/control.ts) atomic. Only offer a slot once both product identities, resources, keys, consumer ownership and Budget readiness pass. Keep unused slots unavailable during setup. Never reassign occupied or retired slots. Rehearse adding capacity without deploying a new Worker per customer.

## Required isolation tests

Run against dedicated, mixed and fully shared layouts. Interleave requests on the same Worker instance. Check responses **and** compare both workspaces' persisted state after each operation.

| Surface | Must pass |
| --- | --- |
| Account and sessions | Wrong owner, forged route, wrong audience, stale handoff, revoked session, alternate Budget login and reviewer access. Preserve the 30-day Finance export exception after expiry. |
| Finance API, mobile and MCP | Existing callbacks, issuers, origin-specific clients, token exchange, revocation and file downloads. A misdirected token, code or attachment ID grants no access. |
| Invoicer | Browser, scoped and revoked API keys, MCP, business switching, nested requests, duplicate invoice numbers, PDF assets and retries. No cross-workspace reads or writes. |
| Data operations | Overlapping imports, exports, backup, restore, reset, sync and transfers. Swap D1, key, queue and R2 bindings separately. Verify rejection before unintended changes. |
| Background work | Duplicate delivery, timed-out lease, interrupted transfer scan, queued cleanup, expired subscription and cutover during an active job. Verify retry and recovery once. |
| Closure | Recheck the assigned owner, active closure stage and lease, both database identities, invoice namespace, bucket and running jobs before erasure. Reject ordinary sessions and keys. Resume partial deletion safely. Preserve other households and all unrelated customer data. |

Extend [portal](../tests/shared-account-portal.test.ts), [access](../tests/bundle-access.test.ts), [MCP](../tests/hosted-mcp.test.ts), [lifecycle](../tests/hosted-lifecycle.test.ts), [jobs](../tests/jobs.test.ts) and [configuration](../tests/budget-config.test.ts) tests. Run `npm run check`, `npm run test:budget:integration`, synthetic browser and mobile flows, and dry-run bundles for every target. Test the real binding and consumer handoff in an isolated staging account.

## Cutover and rollback

Production is a separately authorized release. Use additive migrations and retain compatible rollback builds. Never let a failed write automatically replay against a different service.

1. **Stage.** Deploy the compatibility changes first. Verify backups, markers, key access and routing for both versions. Compare read-only results on synthetic data. Rehearse rollback, including queued jobs and a partially completed closure.
2. **Canary.** Move Invoicer first, then Finance for one designated workspace. Before each move, pause new work for that workspace only. Defer cutover during closure. Stop old scheduling, drain active requests, deferred work and job leases, and record outstanding jobs. Keep old and new entry points fenced by the same CONTROL state.
3. **Switch.** For Finance, pause delivery and transfer the queue consumer while writes are fenced. Verify the new bindings. Conditionally advance the route generation and service target in CONTROL, preserving the customer assignment. Resume requests, delivery and scheduling. Reconcile outstanding jobs. Reject stale traffic on every old origin.
4. **Observe.** Verify per-workspace counts, balances, invoice counters, representative file checks, authorization, webhook behavior and queue recovery. Require two successful scheduled sync cycles on connected canaries, no unexplained data differences and no isolation failures before expanding in small batches.
5. **Roll back** on incorrect routing, failed decryption, duplicate work, persistent backlog or broken access. Fence the affected workspace, drain leases, restore the previous consumer and service selection with a fresh generation, then verify and resume. Use the same live D1s and buckets so recent writes survive. For suspected cross-customer access, isolate the affected group and investigate before reopening. Preserve closure receipts and quarantine throughout.
6. **Retire** old application deployments only after a rollback window, a verified restore and confirmation that no routes, integrations or jobs still depend on them. Preserve required forwarding aliases. Update [hosted launch](hosted-launch.md), [architecture](architecture.md) and [closure](suite-lifecycle.md) instructions.

## Deprecate single-user self-hosting

Handle this as a separate documentation and maintenance change. Hosted private services must never accept a local sign-in shortcut.

- Mark the legacy Finance password, standalone Invoicer admin sign-in, Finance/Invoicer single-key bundle and the same sign-in in the three-app bundle as deprecated for new installations. Update [product guidance](../PRODUCT.md), [README](../README.md), [self-hosting](self-hosted.md) and app guides together. Leave standalone Budget household access and local synthetic development intact.
- Treat independent deployments as operator-managed. Point operators who want the hosted sign-in model to the full Account stack with their own identity provider settings, domains, keys, database assignments and access policy. No replacement single-user installer is planned. Keep this separate from paid Phooey subscriptions.
- Publish the last compatible revision and recovery instructions for existing operators. Preserve D1s, files, queues and encryption keys. For adoption into full auth, verify ownership, seed the workspace identities, migrate scoped integrations and reauthorize where origins change. Retire local browser and admin access only after testing the replacement and rollback. Keep internal service keys distinct from legacy user sign-in.
- Keep existing build and test paths during deprecation. Remove legacy deployment scripts, bundle entry points and CI jobs together in a later cleanup after the recovery path is documented. Preserve source availability and historical releases.
