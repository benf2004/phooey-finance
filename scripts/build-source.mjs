import { mkdir, access, copyFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
// Explicit allowlist: never package credentials, databases, staging files or dependencies.
const paths = [
  "README.md",
  "LICENSE",
  "package.json",
  "package-lock.json",
  ".nvmrc",
  ".dev.vars.example",
  ".gitignore",
  "wrangler.jsonc",
  "wrangler.self-hosted.jsonc",
  "vite.config.ts",
  "vitest.config.ts",
  "tsconfig.json",
  "worker-configuration.d.ts",
  "index.html",
  "AGENTS.md",
  "apps/finance/src",
  "apps/account/src",
  "packages",
  "wrangler.suite.jsonc",
  // The Finance suite archive stays buildable with Budget and the packages
  // above. Budget itself publishes a GitHub source link and LICENSE.txt only.
  ...["README.md", "DESIGN.md", "docs/planning-upgrade.md", ".dev.vars.example", "index.html", "package.json", "package-lock.json", "src", "migrations", "scripts", "tests", "tsconfig.json", "vite.config.ts", "wrangler.jsonc"].map(name=>"apps/budget/"+name),
  ...["README.md","Signing.xcconfig","GoogleSignIn.xcconfig","PhooeyBudget","PhooeyBudgetTests","PhooeyBudgetUITests","PhooeyBudget.xcodeproj/project.pbxproj","PhooeyBudget.xcodeproj/xcshareddata","PhooeyBudget.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved","Engine","BudgetWidgets","WidgetShared","TestSupport","Info.plist","WidgetInfo.plist","PhooeyBudget.entitlements","BudgetWidgets.entitlements"].map(name=>"apps/budget/ios/"+name),
  "apps/finance/ios/README.md",
  "apps/finance/ios/Signing.xcconfig",
  "apps/finance/ios/PhooeyFinance",
  "apps/finance/ios/PhooeyFinance.xcodeproj/project.pbxproj",
  ...["LICENSE", "README.md", "THIRD_PARTY_NOTICES.md", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts", "wrangler.jsonc", "worker-configuration.d.ts", "index.html", "src", "migrations", "public", "scripts", "tests", "docs"].map(name => "apps/invoicer/" + name),
  "apps/account/hosted/migrations",
  "apps/account/hosted/melody",
  "apps/account/hosted/worker.example.json",
  "apps/account/hosted/reports.sql",
  "apps/finance/migrations",
  "apps/finance/public",
  "deployment",
  "scripts",
  "tests",
  "docs",
  ".github",
];
for (const path of paths) await access(path);
await mkdir("dist/client", { recursive: true });
await copyFile("LICENSE", "dist/client/LICENSE.txt");
const result = spawnSync(
  "tar",
  ["--exclude=node_modules", "--exclude=.private", "--exclude=xcuserdata", "--exclude=.DS_Store", "--exclude=.dev.vars", "--exclude=.env", "--exclude=.env.*", "--exclude=*.local.xcconfig", "--exclude=*.mobileprovision", "--exclude=*.xcarchive", "-czf", "dist/client/source.tar.gz", ...paths],
  { stdio: "inherit" },
);
if (result.status !== 0) throw new Error("Source archive creation failed");
console.log(
  "Packaged source at /source.tar.gz (no secrets or application data).",
);
