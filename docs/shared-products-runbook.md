# Shared Finance and Invoicer Workers

This is the operator guide for the [migration design](shared-product-workers.md). Configuration is opt-in. Generating it never changes live routes. Use synthetic data locally and rehearse in an isolated staging account before requesting a production release.

## Local checks

Use Node 24.11+ and the three dependency installs in [AGENTS.md](../AGENTS.md). Run in order because the suite and hosted builds replace the same static assets.

```sh
npm run check
npm run test:budget:integration
npm run test:budget:browser
npm run test:hosted:capacity
npm run test:shared-products
node tests/hosted-transfers-ui.mjs
```

The [isolation tests](../tests/shared-products.test.ts) exercise route changes, concurrent access, credential checks, jobs, closure and rollback. The [runtime test](../tests/shared-products-local.mjs) builds the hosted clients, generates disposable configurations, dry-runs Wrangler, generates binding types and loads the bundles into workerd. It uses temporary databases, synthetic secrets, local queues and test sessions. It blocks external Worker requests. The local release preflight substitutes test records for provider responses.

The [capacity check](../tests/hosted-capacity.mjs) compiles a temporary 5,000-workspace manifest and applies its generated switches in SQLite. The [scheduler test](../tests/budget-dispatch.test.ts) simulates an hour of claims and completions, using a stub for per-household work. These tests measure routing and scheduling correctness. Verify real queue throughput, provider latency and Worker metadata in staging. Budget still binds each household database. At 5,000 households its 5,001 D1 bindings including CONTROL are near [Cloudflare’s approximate binding limit](https://developers.cloudflare.com/d1/platform/limits/). Check the actual upload size and plan additional Budget Workers before exhausting that capacity.

## Automatic workspace refill

The operator job in [hosted-spares.mjs](../scripts/hosted-spares.mjs) counts unassigned, routable workspaces with a ready Budget household. Below two free workspaces it restores the reserve to four. The `spares` group is capped at 12 total, including assigned and quarantined slots. Each new slot gets three databases, one bucket, one queue and independent keys. Only the private group Workers and Budget are redeployed. New routes stay unavailable until migrations, identity checks, deployments, bindings and queue checks pass.

Run from a protected copy of the approved release with Node 24, Wrangler authentication, the built clients, migrations and Worker sources. The operator account needs resource creation and deployment permissions. Keep these out of public Workers. The macOS LaunchAgent `foo.phooey.workspace-capacity` runs every 900 seconds while the operator is logged in. Sleep, network outages and expired credentials delay refills. Inspect the exit status with `launchctl print "gui/$(id -u)/foo.phooey.workspace-capacity"` and check the runner's `capacity.log` and `error.log`.

Use the absolute private state directory. The installed job uses `~/.local/share/phooey-capacity/state`. Back up this directory securely, including the actual targets of links under `.private/launch`. The release directory's `capacity-state` points there and `resources.json` links to `capacity-state/resources.json`. Keep the per-slot keys with that manifest. Never commit state, generated files or logs.

Before a manual deployment, stop scheduling, wait for any active run to finish and verify there is no pending batch. Rebuild the pinned runner from the approved release. Verify the live inventory and update private `spare-pool/active.json` with the source commit (`sha`), CONTROL database ID (`control`), SHA-256 of `JSON.stringify(manifest)` (`manifestHash`) and independently verified 100% Worker version IDs (`versions`, keyed by `portal` and the three exported `targets`). Run the read-only check from that runner before resuming the scheduled `--refill` command.

```sh
node scripts/hosted-spares.mjs --check "$HOME/.local/share/phooey-capacity/state"
```

If a run fails, inspect `spare-pool/pending.json` and its private run directory. Reconcile the provision journal, resource identities, keys, live versions and CONTROL routes before clearing a pending batch or stale lock. Never recycle IDs or regenerate missing keys. At the group limit, review capacity before expanding it. The synthetic refill and recovery tests run under `npm run test:hosted:capacity`.

## Prepare a compatibility release

1. Verify the existing private manifest against independent inventory. Record owners, origins, D1 names and IDs, buckets, queues, consumers, schedules, Worker versions and key references. Preserve the identity issuer, callbacks, Account edge, mail service and Budget targets. Recover each original Finance encryption key and paired invoice service key. If either is unavailable, leave that workspace on its existing deployment.
2. Back up the control plane, both product databases and files. Verify isolated restore, decryption and authorization with outbound traffic disabled. Record counts, representative balances, invoice counters, file checks, pending jobs and sync times. Keep original key material private.
3. With existing slots still unmodified, apply CONTROL migrations through 0019, Finance through 0012 and Invoicer through 0003. Deploy the compatibility gateway and dedicated Workers together using the normal approved release procedure. Verify generation zero on both routes per slot and `DEDICATED_FENCE` on every dedicated Finance deployment. Confirm that cleanup preserves the bucket marker before creating it. Keep a rollback build with these guards.
4. For each managed slot, supply the original base64 `ENCRYPTION_KEY` in `<id>-finance-secret.json` and original `ADMIN_KEY` in `<id>-invoice-secret.json` under the private launch directory. Never commit these files. Hash the exact key strings as UTF-8 without trailing whitespace. Compare against trusted records and verify decryption before activating.

## Generate a candidate

**New capacity** — omit `origin` for new managed slots. Provide unique database IDs, separate keys and `shared` with mode `shared` and generation 1. Use a group with space or name a new one. The canonical Finance and Invoicer hosts serve the workspace. No customer DNS record, custom domain or workers.dev alias is required, including for a managed dedicated rollback. CONTROL stores `@<id>` in its legacy unique origin column for these slots. This internal key never serves as a browser URL. The native Finance handoff returns the canonical host and issues a dashboard cookie scoped to product APIs.

**Existing customers** — retain the slot's existing IDs, origins and Budget configuration. Never remove an existing origin from the manifest. Both the switch and release preflight check that it matches CONTROL. Add this object to the selected slot inside the private resource manifest. Replace the placeholder digests with lowercase SHA-256 hex.

```json
{
  "shared": {
    "group": "first",
    "mode": "invoice",
    "generation": 1,
    "financeKeyHash": "<64 hex characters>",
    "invoiceKeyHash": "<64 hex characters>"
  }
}
```

| Mode | Finance | Invoicer |
| --- | --- | --- |
| No shared entry | Original generation-zero handler | Original dedicated handler |
| `invoice` | Guarded dedicated handler on the original name | Private group |
| `shared` | Private group | Private group |
| `dedicated` | Guarded dedicated rollback | Guarded dedicated rollback |

Increment the generation by one for each change to the pair, including rollback. Keep unchanged workspaces at their existing generation. Never drop a managed entry to roll back. Regenerate from the repository root.

```sh
npm run hosted:configure -- .private/launch/resources.json .private/launch
```

Inspect `product.manifest.json` and the listed runtime configs. The gateway uses one Finance binding per group and one per dedicated slot. It resolves each managed request against the Finance row in CONTROL, verifies its target format and forwards the generation to the private Worker. There is no per-customer routing variable. Moving an assignment still requires the destination group to have the correct bindings and generation. A missing or draining route cannot fall back to another Worker. Each managed `<id>.json` and `<id>-invoicer.json` is a DB-only descriptor for migrations and MCP backfill. Deploy only the listed product configs and required aliases. Shared services must have no public routes, previews or workers.dev access. A workers.dev alias retains its old name with only a gateway binding and its expected origin. Verify the deployed secret list separately. Remove any retained legacy secrets from aliases and departed group members through the approved release process after backing them up. Move exact custom hosts to the gateway.

The initial cap of 24 is a conservative deployment choice. At capacity Finance has 25 D1 bindings including CONTROL, 24 buckets, 24 producers and consumers, 48 workspace secrets, optional logo credentials and one five-minute scheduler. Invoicer has 25 D1 bindings and 24 service keys. Verify account limits and measure CPU, latency, D1 reads, R2 reads, queue age and sync lag in staging. Each Finance operation reads a private marker. Size groups from those results.

## Switch a single workspace

These steps require a separately authorized release. Rehearse both directions before live use. The production launcher also updates suite dependencies and checks live providers. Never invoke it for a local rehearsal.

1. Confirm the owner and origin again. Stop during closure or quarantine. Apply the generated `<id>.drain.sql` to CONTROL. It checks the expected prior generation and origin and fences both products in a single statement. A new spare starts fenced. Pause queue delivery. Drain outstanding requests, deferred callbacks, running job leases, transfer scans and scheduled leases. Record pending jobs.
2. Verify the dedicated bucket contents against the inventory. The reserved R2 object `.phooey-workspace-v1` must contain the exact bytes of `<id>.marker`. Create only if absent and independently verified. Stop on a conflicting marker. Verify both database identities against the independently checked migration targets. Never stamp an unidentified resource from a request.
3. While fenced, detach the previous queue consumer if its Worker changes. Coordinate any required custom domain release. Use the approved hosted deploy path with the complete manifest. The launcher checks route generations, identifiers, key fingerprints and marker contents, migrates and verifies identities, and deploys Invoicer before Finance and the gateway. Keep delivery paused. Confirm one consumer per queue, the correct private services, current generations, the legacy alias and Budget readiness. Recheck the assignment. A failed deployment leaves the slot fenced.
4. Apply only that candidate's `<id>.activate.sql` to CONTROL. Verify both rows and resume delivery. Activation preserves ownership, schedules a one-time job and transfer recovery, and maintains the twice-daily sync and health schedules. A group claims up to eight due tasks every five minutes. Recovery scans at most 100 pending jobs per pass. Reconcile remaining jobs and expired leases with D1. Investigate retries and `workspace.queue.unavailable` or `workspace.schedule.failed` logs. Never blindly replay a failed customer write.
5. Verify both historical and canonical origins, mobile handoff, session expiry, MCP grants, files, invoice keys and PDF output. Compare counts and balances against the baseline. Confirm unrelated workspaces are unchanged. Require two successful scheduled sync cycles on a connected canary before expanding. Run the same procedure for `shared` after the Invoicer-only canary.

## Rollback and retirement

On routing errors, failed decryption, duplicate work, broken access or sustained backlog, drain the affected workspace and restore its previous mode, group, consumer and origin routing with a fresh generation. If already draining, regenerate the previous mode for the same pending generation and skip the second drain. Verify and activate against the same live D1s and bucket so intervening writes survive. Preserve closure receipts, quarantine and identity records. For possible cross-workspace access, isolate the group and investigate before reopening.

Retain the guarded rollback builds and backups until restore and recovery have been verified. Retire superseded deployments and obsolete secret bindings only after reviewing consumers, aliases and OAuth clients. A legacy workers.dev origin may still need its forwarding Worker. Never recycle a closed workspace.
