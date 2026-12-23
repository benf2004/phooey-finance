# phooey! budget for iPhone and iPad

Open [PhooeyBudget.xcodeproj](PhooeyBudget.xcodeproj) and select the **PhooeyBudget** scheme. The app targets iOS and iPadOS 18 and connects only to [hosted Budget](https://budget.phooey.foo). It has its own bundle identifier, session and storage.

## Run the app

Use Xcode 16 or later with an installed iOS simulator and Node.js 24.11 or later. From the repository root, install the locked dependencies once.

```sh
npm ci
npm --prefix budget ci
open budget/ios/PhooeyBudget.xcodeproj
```

Pick an iPhone or iPad simulator and press Command-R. For a physical device, choose a development team in Signing & Capabilities.

Choose **Try a Sample Budget** to explore a fictional household without signing in. Sample records reset when you leave or quit. Debug builds accept `-sample`, optionally followed by `-sampleTab budget` or `-sampleSheet record`.

| Destination | What to try |
| --- | --- |
| Home | Check spending and balances, inspect recent activity and customize sections and your watchlist. |
| Accounts | Search the register, review transfers and duplicates, split transactions, use templates, paste rows, organize categories and import statements. |
| Budget | Set several limits at once, inspect purchases, move available amounts, fund envelopes, schedule bills and review projects. |
| Insights | Compare limits, filter reports, drill into a pivot, export results and manage assets, prices, rates and debt. |

Use **+** or Command-N for quick entry. Open **New Limit** or press Command-L in Budget to set a limit. Tap a date to choose a period, or use the arrows to step through periods. Select a bar on Home to compare income and expenses for that period. Tap **Recent Activity** to open the register. The household menu includes the sync queue, household switching and **Household Settings → Preferences** for appearance and other device options. On iPad, expand the sidebar or hide it for more room. Wide windows show limits alongside purchases, accounts alongside recent activity and the spending chart beside its breakdown.

## Limits and transfers

In **Budget → New Limit**, choose categories together, enter an amount for each and check the preview before saving. A subcategory can have a smaller limit inside its parent. If Housing has $80 left, Repairs can use at most $80 even if its own remaining allowance is higher. Rollover follows each limit and counts once in the household total. Open a parent to inspect the purchases included in each limit, or use **Insights → Spending → Compare Spending Limits** for an unfiltered period.

In **Accounts → Transfer Matches**, switch between suggestions, automatic matches and manual transfers. A posted payment and deposit in different accounts match automatically when the currency and amount agree, their dates are within three days and each has exactly one possible partner. Categorized and reviewed entries qualify. Budget preserves account balances and excludes both sides from income and spending. Payments with several candidates stay separate for review. **Find a Match** can find older payments or transfers between currencies.

**Unlink** restores the original entries. Unlinking or dismissing a pair prevents it from being automatically matched again. A transfer created directly has no earlier entries to restore. Pending entries, linked refunds, split payments and asset activity stay out of automatic matching. Standalone positive expenses and scheduled postings require confirmation.

## Simulator previews

| iPhone | iPad |
| --- | --- |
| [Home](Previews/iPhone-Home.png) | [Home](Previews/iPad-Home.png) |
| [Budget](Previews/iPhone-Budget.png) | [Budget and purchases](Previews/iPad-Budget.png) |
| [New Limit](Previews/iPhone-Limits.png) | [New Limit](Previews/iPad-Limits.png) |
| [Transfer Matches](Previews/iPhone-Transfers.png) | [Transfer Matches](Previews/iPad-Transfers.png) |
| [Insights](Previews/iPhone-Insights.png) | [Insights and breakdown](Previews/iPad-Insights.png) |
| [Accounts](Previews/iPhone-Accounts.png) | [Accounts and recent activity](Previews/iPad-Accounts.png) |
| [Quick entry](Previews/iPhone-Entry.png) | [Quick entry](Previews/iPad-Entry.png) |

## Hosted sign-in

Deploy the companion hosted workers before testing live sign-in and transfer matching. The household service checks the revision and both entries before saving a match. After queued entries are resolved, an Owner or Editor opening a household can automatically match its earlier transactions. Viewers never trigger a write. A running import or sync defers this check. No migration or new mobile secret is required for the mobile routes. The app starts a system authentication session at `/auth/mobile/start`, receives a short-lived code at `phooeybudget://signin` and exchanges it with the original verifier at `/auth/mobile/exchange`. The returned session stays in Keychain.

For invitations, choose **Use an Invitation Link**, paste the hosted link and sign in with the invited email. The recipient can accept or decline without a business workspace. Bank setup uses the existing provider configuration. Lunch Flow uses the hosted callback and returns to `phooeybudget://lunchflow`. Bank connections and assistant access require a signed-in household and the appropriate role. SimpleFIN and Lunch Flow each show their own sync history, including partial results. Assistant tokens default to 90 days and can last 1 to 365 days. Write permissions allow bulk edits without a separate approval, including moving transactions to the trash.

## Local data and sync

- After session expiry, sign in again to access cached records. An offline device learns about access removals when it reconnects.
- A protected, atomic file per user and household holds the latest confirmed ledger and pending entries. The app excludes this directory from device backups. Explicit sign-out removes the user’s cached ledgers and queued entries across households.
- Owners and Editors can record new expenses and income offline. The queue shows pending entries separately from confirmed totals. Edits to existing records, transfers, shared settings and imports require a connection.
- The app refreshes on launch, in the foreground and when connectivity returns. It rechecks access and revision, preserves the exact transaction payload and request key for retries, and pauses conflicting entries for review. Compare possible duplicates before choosing **Use Existing Purchase** or **Keep Both**.
- Transaction and report exports, undo and Trash are available. Household backup and recovery remain outside this app.

## Implementation

SwiftUI renders the screens and Swift Charts renders the charts. The build phase in [Engine/build.sh](Engine/build.sh) bundles the shared household rules through [Engine/bridge.ts](Engine/bridge.ts) with the installed esbuild binary. JavaScriptCore runs the local bundle for calculations, previews and file conversions. Period, rollover, envelope and split allocation results stay available offline. Monetary amounts travel as integer minor units. The service remains authoritative for hosted writes.

## Verify

Use Command-U with a simulator selected to run both test targets. The UI tests cover large text, canceling changes, saving multiple limits, rotating during entry, report controls and reviewing transfer pairs. Unit tests exercise the bundled engine and a simulated household service using temporary storage and fictional records. Run the companion service checks from the repository root.

```sh
npm test -- tests/budget.test.ts tests/bundle-access.test.ts
npm --prefix budget test
npm run typecheck
npm --prefix budget run typecheck
```

For a release check, use a disposable hosted household on two devices. Give Food $200 and Dining $50. Record $42.50 in Food offline and relaunch. Confirm the entry is queued and the confirmed Food balance stays at $200. Reconnect and verify one purchase, $157.50 remaining and the same result on the web. Move $25 from Dining to Food. Verify $182.50 remains and the account balance is unchanged.

Also check an invited Viewer, a removed member, a lost server response, an imported duplicate and a changed category. Try a narrow iPad window and rotate during entry. Review labels with VoiceOver, larger type, increased contrast, Reduce Motion and both appearances. Verify bank authorization and revocation with test provider accounts before distribution.
