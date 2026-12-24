# Phooey Account and hosted gateway

Account owns shared hosted sign-in, security, settings, billing and entitlement routing. The gateway in src/worker.ts serves the Account portal and routes Finance, Budget and Invoicer to assigned workspace services. The control-plane migrations and pinned Melody overlay are under hosted/. Financial records stay in their respective product databases.

Run root typecheck, test and build commands. See [the monorepo map](../../AGENTS.md) and [hosted release guide](../../docs/hosted-launch.md) before preparing a release. Generate configs from a private manifest and verify existing identities, domains and bindings; don't deploy as part of a local code check.
