# Use the Finance MCP server

Connect an AI assistant to search your business ledger, summarize transactions or help categorize expenses.

Phooey charges no extra fee for transaction sync through MCP. A compatible client can add or update transactions from a source you provide with your permission. Automatic bank imports use a separate [SimpleFIN subscription](../simplefin.md).

## Connect to Finance

1. Open [Finance](https://finance.phooey.foo/) and sign in to your business ledger.
2. Open **Connections** in the sidebar and locate **AI & MCP access**.
3. Copy the server address: `https://finance.phooey.foo/mcp`.

![Finance AI and MCP access panel, Copy server URL and Create access token highlighted](../assets/finance-mcp-settings.png)

**Where to click:** ① Connections → ② Copy server URL. For manual authentication, select ③ Create access token.

Choose OAuth in a compatible MCP client, or follow the [ChatGPT custom connection steps](../mcp.md#connect-from-chatgpt). If prompted, sign in through `account.phooey.foo` for hosted Finance. Review access in Finance before approving.

## Create a personal access token

1. Choose **Create access token**.
2. Name the connection and set an expiry from 1 to 365 days.
3. Select only `finance:read` unless the assistant needs to make changes.
4. Select **Create token** and copy the secret when shown.
5. Add it to your MCP client as a private Bearer credential: `Authorization: Bearer YOUR_TOKEN`.

![Finance Create access token dialog, including connection name, expiry, read permission and Create token](../assets/finance-mcp-token.png)

**Where to click:** ① Connection name → ② expiry → ③ read permission → ④ Create token.

## Choose permissions

| Scope | What it allows |
| --- | --- |
| `finance:read` | Read accounts, transactions, categories, rules and reports; export transactions. |
| `transactions:write` | Create, modify, categorize and link transactions. |
| `rules:write` | Create and edit categories, delete unused categories, and save or apply categorization rules. |
| `tax:write` | Save tax profiles or record tax payments. |
| `sync:write` | Request a bank sync. |

The server does not initiate bank payments or file taxes. Ask the assistant to review proposed edits before granting write access or approving changes.

## Try these requests

- “Search my Finance ledger for subscription expenses last month, without changing anything.”
- “List uncategorized transactions and suggest categories. Wait before saving.”
- “Find possible transfers between my own accounts for this month.”

For clients using tool names directly, start with `list_accounts`, `search_transactions`, `get_transaction` or `get_report`. Transaction edits require the current revision. Use a unique request key for supported writes and reuse it only when retrying the same operation.

Use `list_categories` to read category IDs and settings. To edit, send the ID and complete category to `save_category`. To permanently delete an unused category, send its ID and a request key to `delete_category`. Finance blocks deletion while transactions, splits, rules, transfers or payee defaults still use the category.

## Disconnect

Return to **Connections → AI & MCP access**. Select the revoke icon beside the relevant access token, then remove the connection from your assistant. If OAuth authorization expires, reconnect.

For self-hosting, copy the MCP URL from your own installation. Prefer a scoped connection over the full-access owner key.
