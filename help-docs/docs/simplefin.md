# Connect your bank with SimpleFIN

SimpleFIN Bridge connects supported financial institutions to compatible apps. You can use it to import balances and transactions into Phooey Budget or Finance without typing each transaction manually.

## 1. Create your Bridge account

Go to [SimpleFIN Bridge](https://beta-bridge.simplefin.org/). Before subscribing, check that your institution appears in the [supported institutions search](https://beta-bridge.simplefin.org/search-institutions).

![SimpleFIN's public home page with Get started highlighted](assets/simplefin-public-start.png)

**Where to click:** ① Get started.

*Actual public SimpleFIN Bridge screen, captured while signed out on December 23, 2026.*

1. On the sign-in page, enter your email address. The same form registers new accounts.
2. Select **Send sign-in email** and follow the link in your inbox. If you've already set up a passkey, you can use that instead.

![SimpleFIN's public sign-in and registration screen with the email field and Send sign-in email button highlighted](assets/simplefin-public-signin.png)

**Where to click:** ① Email address → ② Send sign-in email.

*Actual signed-out screen. The form is empty; the address shown is its placeholder.*

3. After signing in, choose a Bridge subscription. SimpleFIN currently advertises $1.50/month or $15/year, plus applicable tax. Review its live pricing and billing details before subscribing.

SimpleFIN charges separately from any Phooey hosted subscription. You don't need bank syncing to use manual transactions or CSV import.

## 2. Connect your financial institution

If you're unsure whether SimpleFIN supports your institution, open its [public institution search](https://beta-bridge.simplefin.org/search-institutions).

![SimpleFIN supported institutions page with empty search field and Search highlighted](assets/simplefin-public-institutions.png)

**Where to click:** ① Enter an institution name → ② Search.

*Actual public SimpleFIN Bridge screen. No personal institution search was performed. SimpleFIN currently lists US and Canadian bank connections.*

Once you're signed in:

1. Navigate to the account linking area and choose your financial institution.
2. Follow the institution's authentication and consent process. You may be redirected to your bank or asked to complete additional verification.
3. Complete the connection for the accounts you want available to SimpleFIN.

If an institution isn't listed or can't connect, use [CSV import in Budget](budget/import-csv.md) or [Finance](finance/import-csv.md) instead. No authenticated bank, subscription, or account management screen is pictured here.

## 3. Create a setup token

1. Open the SimpleFIN Bridge app connections area.
2. Create a new setup token using [the setup-token page](https://bridge.simplefin.org/simplefin/create).
3. Copy the token, then immediately return to Phooey.

![Diagram: create a one-time token in SimpleFIN Bridge, paste into Budget or Finance, then choose which accounts to sync](assets/simplefin-token-flow.svg)

*Illustration, not a screenshot of a live account.*

**Where to click:** ① Create the setup token in SimpleFIN → ② Paste in Phooey Connections → ③ Choose accounts → ④ Start your first sync.

A setup token is a one-time credential. Treat it like a password. Never paste it into support messages, screenshots, or shared documents. Phooey exchanges it for an access credential automatically. You do not need to copy that second credential.

## 4. Connect Phooey and select accounts

Follow the guide for the app you're using:

- [Connect SimpleFIN to Budget](budget/bank-sync.md)
- [Connect SimpleFIN to Finance](finance/bank-sync.md)

To connect both apps, create a separate setup token for each. Their ledgers and connection settings are separate.

## 5. Check your first sync

After choosing accounts and a starting date, start the import. Check that each intended account appears and that recent transactions and balances look right. Available history depends on the financial institution; older dates may not return every transaction.

SimpleFIN imports financial data; it does not initiate payments or move money.

## If something goes wrong

See [bank sync troubleshooting](troubleshooting.md#bank-sync) or the [official SimpleFIN documentation](https://beta-bridge.simplefin.org/info/developers).
