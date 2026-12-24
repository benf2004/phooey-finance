# Working from one Phooey repository

Use the Phooey repository root for new Codex work; see [AGENTS.md](../AGENTS.md). Source history is retained, including the homepage and help center histories. Finance, Invoicer, Budget and Account remain separate products with their existing hosted routes and database ownership.

- The root package orchestrates Finance/Account and the shared Worker, while Budget and Invoicer use their own package manifests and lockfiles in apps/. The shared packages are ordinary source imports, not copied app code.
- Start the Budget or Finance Xcode project within its app's ios folder. Local Signing.local.xcconfig files are ignored; shared project files include an optional local configuration. Physical-device and widget App Group provisioning still require Xcode verification.
- The homepage in apps/site retains the existing static publisher and custom domain. For an explicitly approved homepage release, sync the selected static files to the existing publisher checkout and review the diff before publishing. Help content in apps/docs builds and deploys independently to its existing static Worker. The source migration does not alter DNS or hosting.
- The root source archive is the open-source Finance/Account/Budget/Invoicer product source offer, including the native projects and shared packages. It intentionally excludes private files, local signing configuration, dependency directories and independent static publisher assets. The full repository includes the static site and help center.

Existing hosted resource manifests can be retained in the ignored .private/launch directory. Config generation is local only:

    npm run hosted:configure -- .private/launch/resources.json .private/launch

Do not duplicate private provider secret files into a new source repository, regenerate production resources just because the checkout moved, or deploy a different Worker/account. Verify generated entry paths, IDs, domains, binding names and service assignments against the existing release before an authorized deployment. The historical checkouts can stay in place while ongoing branches finish; new work should start from this root and use short-lived worktrees.
