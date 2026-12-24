# phooey! budget for iPhone and iPad

Open [PhooeyBudget.xcodeproj](PhooeyBudget.xcodeproj) and select the **PhooeyBudget** scheme. The app targets iOS and iPadOS 18 and connects to [hosted Budget](https://budget.phooey.foo) or a self-hosted Budget server over HTTPS. It has its own bundle identifier, session and storage.

## Run the app

Use Xcode 16 or later with an installed iOS simulator and Node.js 24.11 or later. From the repository root, install the locked dependencies once.

```sh
npm ci
npm --prefix apps/budget ci
open apps/budget/ios/PhooeyBudget.xcodeproj
```

Pick an iPhone or iPad simulator and press Command-R. For a physical device, choose a development team in Signing & Capabilities.

Sign in from the welcome screen, or choose **Sign up** to create an account. For a private installation, use **Connect to your server**.

| Destination | What to try |
| --- | --- |
| Home | Check spending and balances, inspect recent activity and customize sections and your watchlist. |
| Accounts | Search the register, review transfers and duplicates, split transactions, use templates, paste rows, organize categories and import statements. |
| Budget | Set several limits at once, inspect purchases, move available amounts, fund envelopes, schedule bills and review projects. |
| Insights | Compare limits, filter reports, drill into a pivot, export results and manage assets, prices, rates and debt. |

Use **+** or Command-N for quick entry. Open **New Limit** or press Command-L in Budget to set a limit. In Budget, tap a date to choose a period or use the arrows to step through periods. In Insights, tap the date range to choose **This Month**, **Last Month**, **This Quarter**, **This Year**, or **Custom**. Clearing filters keeps the dates you chose. Tap the Home chart to see the posted cash balance on a particular date and the change since the opening balance. Use **Insights → Cash flow** to compare income and expenses across periods. Tap **Recent Activity** to open the register. In **Spending by category**, tap a segment to see its amount or open a row for its purchases. The household menu includes the sync queue, household switching and **Household Settings → Preferences** for appearance and other device options. On iPad, expand the sidebar or hide it for more room. Wide windows show limits alongside purchases, accounts alongside recent activity and the spending chart beside its breakdown.

## Limits and transfers

In **Budget → New Limit**, choose categories together, enter an amount for each and check the preview before saving. A subcategory can have a smaller limit inside its parent. If Housing has $80 left, Repairs can use at most $80 even if its own remaining allowance is higher. Rollover follows each limit and counts once in the household total. Open a parent to inspect the purchases included in each limit, or use **Insights → Spending → Compare Limits** for an unfiltered period.

In **Accounts → Transfer Matches**, switch between suggestions, automatic matches and manual transfers. A posted payment and deposit in different accounts match automatically when the currency and amount agree, their dates are within three days and each has exactly one possible partner. Categorized and reviewed entries qualify. Budget preserves account balances and excludes both sides from income and spending. Payments with several candidates stay separate for review. **Link Transactions** also finds older entries and transfers between currencies.

In **Add Transaction → Transfer**, choose a destination to record both sides, or tap **Link the other side** to use a deposit that already exists. If the amount is blank, choosing a deposit in the same currency fills it in. Saving adds only the withdrawal.

Open a saved transaction to link two existing entries. Search by payee, category, account, date or amount. Use **Change** to replace the match in one save. All three records stay in their accounts. Linking requires an online editor and a server with support for manual transfer matches.

**Unlink** restores the original entries. Unlinking or dismissing a pair prevents it from being automatically matched again. For a directly entered transfer, both entries remain transfers after unlinking. Budget hides Change and Unlink when the pair can’t be restored safely. Pending entries, linked refunds, split payments and asset activity stay out of automatic matching. Standalone positive expenses and scheduled postings require confirmation.

## Simulator previews

See sign-in on [iPhone SE](Previews/iPhoneSE-Welcome.png) and [iPhone in Dark Mode](Previews/iPhone-WelcomeDark.png).

| iPhone | iPad |
| --- | --- |
| [Sign in](Previews/iPhone-Welcome.png) | [Sign in](Previews/iPad-Welcome.png) |
| [Home](Previews/iPhone-Home.png) | [Home](Previews/iPad-Home.png) |
| [Spending by category](Previews/iPhone-Spending.png) | [Spending by category in Dark Mode](Previews/iPad-Spending.png) |
| [Transactions](Previews/iPhone-Register.png) | [Transactions](Previews/iPad-Register.png) |
| [Edit transaction](Previews/iPhone-Edit.png) | [Edit transaction](Previews/iPad-Edit.png) |
| [Budget](Previews/iPhone-Budget.png) | [Budget and purchases](Previews/iPad-Budget.png) |
| [New Limit](Previews/iPhone-Limits.png) | [New Limit](Previews/iPad-Limits.png) |
| [Transfer Matches](Previews/iPhone-Transfers.png) | [Transfer Matches](Previews/iPad-Transfers.png) |
| [New transfer](Previews/iPhone-TransferEditor.png) | [New transfer](Previews/iPad-TransferEditor.png) |
| [Link the other side](Previews/iPhone-TransferPicker.png) | [Link the other side](Previews/iPad-TransferPicker.png) |
| [Linked transaction](Previews/iPhone-Counterpart.png) | [Linked transaction](Previews/iPad-Counterpart.png) |
| [Insights](Previews/iPhone-Insights.png) | [Insights and breakdown](Previews/iPad-Insights.png) |
| [Accounts](Previews/iPhone-Accounts.png) | [Accounts and recent activity](Previews/iPad-Accounts.png) |
| [Quick entry](Previews/iPhone-Entry.png) | [Quick entry](Previews/iPad-Entry.png) |

## Hosted sign-in

Use the email and password form, **Continue with Apple**, **Continue with Google** or **Use a passkey**. Apple and passkeys use AuthenticationServices directly. [Google Sign-In for iOS](https://developers.google.com/identity/sign-in/ios/sign-in) can display Google's system account or consent sheet. No method opens the Phooey login page. Canceling a prompt leaves you on the form.

Apple and Google sign in to an existing linked identity. To add a provider, sign in another way and connect it in Phooey Account. New users can choose **Sign up**. Email verification, password recovery, authenticator codes and second-factor security keys stay in the app. Open a Budget invitation directly or use **Sign up → Use an invitation link**. Sign in with the invited address to accept or decline.

On the hosted welcome screen, Budget prepares an anonymous Google sign-in challenge with Phooey Account. The app keeps it in memory for one use within two minutes and contacts Google only after a tap. Apple and Google send the Budget PKCE challenge and state with the provider options request. Email and passkey sign-in start at `/auth/mobile/start`. Budget validates the callback destination and state, then exchanges a short-lived code with its original verifier at `/auth/mobile/exchange`. Only the Budget session is retained. The system browser used to connect Lunch Flow is independent of sign-in.

### Configure a hosted release

1. In Apple Developer, enable **Sign in with Apple** and **Associated Domains** for `foo.phooey.budget`. Use [the same primary App ID group](https://developer.apple.com/help/account/capabilities/group-apps-for-sign-in-with-apple/) as Melody’s web Services ID so existing Apple subjects match. Refresh provisioning profiles. The signed application identifier must match `BCU8ZR2922.foo.phooey.budget` in the gateway’s association file.
2. [GoogleSignIn.xcconfig](GoogleSignIn.xcconfig) already contains the public iOS client prefix for Budget. Verify that the corresponding [iOS client](https://console.cloud.google.com/auth/clients?project=504523836478) uses bundle ID `foo.phooey.budget` and team ID `BCU8ZR2922`. If replacing the client, follow [Google’s iOS setup](https://developers.google.com/identity/sign-in/ios/start-integrating) in the same project as Melody’s web client. Enter only the part before `.apps.googleusercontent.com`. Xcode generates the full client ID and reversed callback scheme. Keep all secrets out of the app.
3. Release the updated Melody overlay and account gateway before distributing the app. The launch script sets `budgetGoogleServerClient` to Melody’s existing web client ID. When generating configs directly, set this field in the private resource manifest. The gateway needs both IDs for [Google token verification](https://developers.google.com/identity/sign-in/ios/backend-auth). It verifies provider tokens and one-time nonces, checks the active Melody profile and existing subject link, and applies the same second-factor and household checks as email sign-in.
4. Check that [the association file](https://account.phooey.foo/.well-known/apple-app-site-association) returns JSON without a redirect. The [passkey domain](https://developer.apple.com/documentation/authenticationservices/supporting-passkeys) is `account.phooey.foo`. On a signed device, test an existing passkey, both linked providers, prompt cancellation, second-factor verification and logout.

## Self-hosted sign-in

1. Choose **Connect to your server**. Enter the HTTPS address of the standalone installation (for example, `https://house.example.test`) or the suite's Budget address (`https://house.example.test/budget`).
2. Tap **Check Server**. The app checks the installation's `/api/bootstrap` response without credentials. Verify the displayed address before continuing. If it is wrong, tap **Change Server**.
3. Enter your installation’s owner key (`ADMIN_KEY`) or a member access key and tap **Sign In**. A new member opens the private, single-use invitation link on that server first and saves the issued key.

The installation must have a trusted HTTPS certificate and accept requests directly at the entered address. The app rejects HTTP, arbitrary paths, embedded credentials, query strings, fragments and redirects. The Budget API uses a key for owner and member access on both standalone and suite installations. The app keeps the returned Budget session in Keychain and discards the key.

To switch accounts or servers, resolve pending entries and choose **Household → Sign Out** before signing in again. A server address, including its port and optional `/budget` mount, identifies a separate installation. Its session, preferences and saved ledgers are isolated from other installations.

## Shared services

The household service checks the revision and both entries before saving a transfer match. After queued entries are resolved, an Owner or Editor opening a household can automatically match its earlier transactions. Viewers never trigger a write. A running import or sync defers this check.

Bank connections and assistant access require a signed-in household and the appropriate role. Hosted Lunch Flow uses the system callback at `phooeybudget://lunchflow`. Self-hosted Lunch Flow uses an API key. SimpleFIN and Lunch Flow each show their own sync history, including partial results. Assistant tokens default to 90 days and can last 1 to 365 days. Write permissions allow bulk edits without a separate approval, including moving transactions to the trash.

## Home Screen widgets

In **Household Settings → Widgets**, turn on **Show amounts in widgets** for the current household. Review the preview, then touch and hold the Home Screen and choose **Edit → Add Widget**. Search for Budget. Each widget supports small, medium and large sizes on iPhone and iPad.

| Widget | Opens |
| --- | --- |
| Spending | Insights, filtered to the current calendar month through today. Refunds reduce spending. |
| Available budget | Budget for the current household period. The ring shows the share spent. |
| Cash balance | Accounts. The chart follows cash in the household currency. |

The widgets show confirmed totals. Open Budget to sync. Offline and queued entries have status labels. A snapshot expires at the earliest of the household’s next midnight, session expiry and 24 hours after the last sync. WidgetKit schedules the actual display refresh. Changing household or signing out clears the shared file and requests a timeline reload.

Register the `group.foo.phooey.budget` App Group for both `foo.phooey.budget` and `foo.phooey.budget.widgets` before device distribution. The widget extension uses Complete Data Protection. It reads one protected summary with integer amounts, aggregate chart points and freshness metadata. Only the app has the ledger, network client and session. The extension offers no Lock Screen families.

The simulator tests exercise snapshot validation, privacy, account changes, navigation and the three sizes. WidgetRenderTests attaches individual light and dark PNGs using native simulator windows with explicit widget margins. Verify the installed extension in the widget gallery and check locked-device behavior on a signed device before distribution.

## Local data and sync

- After session expiry, sign in again to access cached records. An offline device learns about access removals when it reconnects.
- A protected, atomic file per installation, user and household holds the latest confirmed ledger and pending entries. The app excludes this directory from device backups. Explicit sign-out removes the user’s cached ledgers and queued entries across households. When offline, sign-out clears local access but cannot revoke the session on the server.
- Owners and Editors can record new expenses and income offline. The queue shows pending entries separately from confirmed totals. Edits to existing records, transfers, shared settings and imports require a connection.
- The app refreshes on launch, in the foreground and when connectivity returns. It rechecks access and revision, preserves the exact transaction payload and request key for retries, and pauses conflicting entries for review. Compare possible duplicates before choosing **Use Existing Purchase** or **Keep Both**.
- Transaction and report exports, undo and Trash are available. Household backup and recovery remain outside this app.

## Implementation

SwiftUI renders the screens and Swift Charts renders the charts. The build phase in [Engine/build.sh](Engine/build.sh) bundles the shared household rules through [Engine/bridge.ts](Engine/bridge.ts) with the installed esbuild binary. JavaScriptCore runs the local bundle for calculations, previews and file conversions. Period, rollover, envelope and split allocation results stay available offline. Monetary amounts travel as integer minor units. The connected service remains authoritative for writes.

## Verify

Use Command-U with a simulator selected to run both test targets. The UI tests cover large text, canceling changes, saving multiple limits, rotating during entry, editing from search, splitting amounts, report controls and linking, changing and unlinking transfers. Unit tests exercise the bundled engine and a simulated household service using temporary storage and fictional records. UI tests launch a separate simulator app, `BudgetUITestHost`, with synthetic responses, temporary storage and an in-memory vault. The production target excludes the test host and its fixtures. The authentication tests exercise password verification, signup, recovery, sign-in state, server discovery, access keys, session changes and logout without contacting providers or production services. Live provider and passkey authorization need separate staging checks.

Run the companion service checks from the repository root.

```sh
npm test -- tests/budget.test.ts tests/bundle-access.test.ts
npm --prefix apps/budget test
npm run typecheck
npm --prefix apps/budget run typecheck
```

For a release check, use a disposable hosted household on two devices. Give Food $200 and Dining $50. Record $42.50 in Food offline and relaunch. Confirm the entry is queued and the confirmed Food balance stays at $200. Reconnect and verify one purchase, $157.50 remaining and the same result on the web. Move $25 from Dining to Food. Verify $182.50 remains and the account balance is unchanged.

Also check an invited Viewer, a removed member, a lost server response, an imported duplicate and a changed category. Try a narrow iPad window and rotate during entry. Review labels with VoiceOver, larger type, increased contrast, Reduce Motion and both appearances. Verify bank authorization and revocation with test provider accounts before distribution.

Machine-local signing may be set in Signing.local.xcconfig beside the project (ignored by Git); choose the correct Apple team and verify App Group/device provisioning in Xcode before a physical build.
