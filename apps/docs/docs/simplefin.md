# Connect your bank with SimpleFIN

SimpleFIN Bridge connects supported financial institutions to compatible apps. You can use it to import balances and transactions into Phooey Budget or Finance without typing each transaction manually.

## 1. Create your Bridge account

Go to [SimpleFIN Bridge](https://beta-bridge.simplefin.org/). Before subscribing, check that your institution appears in the [supported institutions search](https://beta-bridge.simplefin.org/search-institutions).

![SimpleFIN's public home page with Get started highlighted](assets/simplefin-public-start.png)

**Where to click:** ① Get started.

1. On the sign-in page, enter your email address. The same form registers new accounts.
2. Select **Send sign-in email** and follow the link in your inbox. If you've already set up a passkey, you can use that instead.

![SimpleFIN's public sign-in and registration screen with the email field and Send sign-in email button highlighted](assets/simplefin-public-signin.png)

**Where to click:** ① Email address → ② Send sign-in email.

3. After signing in, review SimpleFIN’s prices and choose a Bridge subscription.

SimpleFIN bills you directly for [SimpleFIN Bridge](https://beta-bridge.simplefin.org/) at **$1.50/month** or $15/year plus tax. Phooey adds no fee.

You can also sync transactions through the [Budget MCP server](budget/mcp.md) or [Finance MCP server](finance/mcp.md) for free using a compatible client and your own data source.

**Managed bank sync is unavailable.** The proposed fee is $5/year for up to two bank logins across Budget and Finance. Each extra login adds $5/year. One login counts once, even with multiple accounts. SimpleFIN connections are separate.

## 2. Connect your financial institution

If you're unsure whether SimpleFIN supports your institution, open its [public institution search](https://beta-bridge.simplefin.org/search-institutions).

![SimpleFIN supported institutions page with empty search field and Search highlighted](assets/simplefin-public-institutions.png)

**Where to click:** ① Enter an institution name → ② Search.

SimpleFIN currently supports US and Canadian bank connections.

Once you're signed in:

1. Navigate to the account linking area and choose your financial institution.
2. Follow the institution's authentication and consent process. You may be redirected to your bank or asked to complete additional verification.
3. Complete the connection for the accounts you want available to SimpleFIN.

If an institution isn't listed or can't connect, use [CSV import in Budget](budget/import-csv.md) or [Finance](finance/import-csv.md) instead.

## 3. Create a setup token

In SimpleFIN Bridge, open **My account**. Under Apps, select **New app connection**.

![New app connection button highlighted](assets/simplefin-connection-menu.png)

**Where to click:** ① New app connection.

Enter a name that describes the app, such as Phooey Budget or Phooey Finance, and select **Create Setup Token**.

![Name / Description field and Create Setup Token button highlighted](assets/simplefin-create-token.png)

**Where to click:** ① Name / Description → ② Create Setup Token.

On the next screen, select **Copy to clipboard** and return to Phooey. SimpleFIN shows the setup token only once.

![Setup Token Created screen, with the private token blacked out and Copy to clipboard highlighted](assets/simplefin-copy-token.png)

**Where to click:** ① Copy to clipboard.

A setup token is a one-time credential. Treat it like a password. Never share it in support messages or screenshots. Phooey exchanges it for an access credential automatically.

## 4. Connect Phooey and select accounts

Follow the guide for the app you're using:

- [Connect SimpleFIN to Budget](budget/bank-sync.md)
- [Connect SimpleFIN to Finance](finance/bank-sync.md)

To connect both apps, create a separate setup token for each. Their ledgers and connection settings are separate.

## 5. Check your first sync

After choosing accounts and a starting date, start the import. Check that each intended account appears and that recent transactions and balances look right. How far back transactions go depends on your bank. If it doesn't provide the history you need, import a CSV in [Budget](budget/import-csv.md) or [Finance](finance/import-csv.md).

SimpleFIN imports financial data; it does not initiate payments or move money.

## If something goes wrong

See [bank sync troubleshooting](troubleshooting.md#bank-sync) or the [official SimpleFIN documentation](https://beta-bridge.simplefin.org/info/developers).
