# Use the Budget MCP server

Ask an AI assistant to summarize spending, find transactions, review a budget, or propose categorization changes.

Phooey charges no extra fee for transaction sync through MCP. A compatible client can add or update transactions from a source you provide with your permission. Automatic bank imports use a separate [SimpleFIN subscription](../simplefin.md).

## Connect to Budget

1. Open [Budget](https://budget.phooey.foo/) and select the household you want to connect.
2. Open **Settings → Connections** and find **Assistant connections**.
3. Copy the server URL: `https://budget.phooey.foo/mcp`.

![Budget Connections showing the MCP server address, Copy URL and New token](../assets/budget-mcp-settings.png)

**Where to click:** ① Connections → ② Copy URL. For manual authentication, choose ③ New token.

Use OAuth in a compatible remote MCP client, or follow the [ChatGPT custom connection steps](../mcp.md#connect-from-chatgpt). If prompted, sign in through `account.phooey.foo` for hosted Budget. Verify the household and permissions in Budget before allowing access.

## Create a private token

Use this alternative when your MCP client accepts a Bearer token.

1. Choose **New token**.
2. Name the connection and set an expiry from 1 to 365 days.
3. Leave all optional permissions unchecked for read-only access.
4. Choose **Create token** and copy the token when it appears. Budget only displays it once.
5. Store it securely in the client's credential settings with the header `Authorization: Bearer YOUR_TOKEN`.

![Budget Create MCP token dialog with name, expiry, permissions and Create token highlighted](../assets/budget-mcp-token.png)

**Where to click:** ① Connection name → ② expiry → ③ optional permissions → ④ Create token.

## Choose permissions

| Access | What it allows |
| --- | --- |
| Read only | Read all records in the selected household, including accounts, transactions, budgets and reports. |
| Edit transactions | Create or edit records, categorize, link transfers and move transactions to the trash. |
| Edit categories | Edit, archive or restore categories. Replacing a category also requires permission to edit transactions and budget targets, plus any affected rules or scheduled payments. |
| Edit budget targets | Change budget targets and related allocations supported by the MCP tool. |
| Edit rules | Modify categorization rules. Applying a rule also requires transaction write access. |
| Edit scheduled payments | Change scheduled-payment records. |

Optional edits depend on your household role. Authorized changes can apply immediately, including bulk edits and moves to trash. Ask the assistant to preview changes before saving.

## Try these requests

- “Using Budget, summarize last month's spending by category. Don't change anything.”
- “Show transactions that look uncategorized this month.”
- “Preview renaming Dining to Restaurants and show me which fields will change.”
- “Preview categorization changes for those transactions. Wait for my approval before saving.”

For clients using tool names directly, start with `budget_accounts`, `budget_transactions`, `budget_budgets` or `budget_reports`. The write tool is `budget_change`; it supports previewing and requires the current revision and a unique request key.

Use `budget_categories` to find category IDs. In `budget_change`, the `category` action edits or archives a category. Archiving keeps past transactions in place. The `removeCategory` action moves references to a replacement across all dates and archives the original category for historical plans. Existing connections need a new authorization with **Edit categories**.

## Disconnect

In **Settings → Connections → Assistant connections**, find the named connection and choose **Revoke**. Remove the connection from your assistant too. Expired tokens require new authorization.

On a self-hosted installation, use the MCP URL displayed in your own Budget settings, not the hosted URL.
