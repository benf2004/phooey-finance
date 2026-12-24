# Phooey monorepo

This is the canonical Phooey repository. Work from this root and the latest main. Use a short-lived worktree/branch for concurrent changes; do not create another permanent clone per feature.

## Source map

| Product or service | Source and ownership |
| --- | --- |
| Budget | apps/budget/src (standalone web/Worker and hosted household service), apps/budget/ios/PhooeyBudget.xcodeproj (native iPhone/iPad + widgets) |
| Finance | apps/finance/src/client (web), apps/finance/src/server (ledger API/Worker), apps/finance/migrations, apps/finance/ios/PhooeyFinance.xcodeproj |
| Invoicer | apps/invoicer/src, including web, API/MCP, PDF and migrations |
| Account | apps/account/src (shared hosted identity, billing, routing, admin, security), apps/account/hosted/melody (pinned identity overlay), apps/account/hosted/migrations (control plane only) |
| Help center | apps/docs (Markdown, renderer, static Worker) |
| Homepage | apps/site (static homepage; existing publisher intentionally unchanged by repository migration) |
| Shared | packages/shared (UI/data helpers), packages/bank (bank transports), packages/suite (self-hosted Worker dispatch) |
| Cross-product release | deployment/ (account edge and invite mail), scripts/ (builds/release orchestration), tests/ (root Finance, Account and cross-app tests), docs/ (engineering/deployment docs) |

Finance and the account portal intentionally share the root Vite entry/build assets (index.html and apps/finance/public). The root Wrangler configurations build Finance or the combined self-hosted suite; the hosted account gateway is apps/account/src/worker.ts and routes hosted products to isolated storage services. Do not split or duplicate that gateway, change tenancy, or weaken authentication to match directory names. Budget and Invoicer keep separate manifests and lockfiles; shared code has one source.

## Build and test

Run from the repository root:

- npm ci; npm --prefix apps/budget ci; npm --prefix apps/invoicer ci
- npm run typecheck; npm test — Finance, Account and suite tests
- npm --prefix apps/budget test; npm --prefix apps/invoicer test
- npm run build — Finance client and hosted gateway dry-run bundle
- npm run build:self-hosted; npm run build:suite — bundled two- and three-product variants
- npm run check; npm run test:budget:integration — local validations (synthetic data)
- python3 apps/docs/tools/build.py — help center static build
- open apps/budget/ios/PhooeyBudget.xcodeproj — native Budget
- open apps/finance/ios/PhooeyFinance.xcodeproj — native Finance

Follow each app's README. Keep the Budget native calculation engine on the shared Budget source model; do not fork its TypeScript rules. Do not install to physical devices or publish to App Store as part of a build/test.

## Release boundaries

Production deployment is a separate explicit action. Keep public URLs, Worker/service/DB names, binding IDs, OAuth issuer and registered callbacks unchanged when editing paths. Hosted config generation is local against a private manifest; see docs/hosted-launch.md. The help site has its own app-relative Wrangler config; the homepage retains its existing publication destination. Do not add secrets, provisioning profiles, real ledger fixtures, .private, .dev.vars, .env, node_modules, xcuserdata or generated archives to Git or the public source offer.

Keep old checkouts/archives for reference only. Do not edit more than one copy of the same source; never reset or delete dirty work without saving and reviewing unique changes.

For an existing hosted installation, retain the verified private resource manifest locally at .private/launch/resources.json and regenerate configs with npm run hosted:configure -- .private/launch/resources.json .private/launch. The old checkout's provider credentials remain in their approved private storage; only load them for a separately authorized release. Never run hosted:launch prepare merely to discover or relocate an existing deployment. Account, Budget, Finance and Invoicer use the existing known Worker targets; the account edge and mail service remain private bindings.
