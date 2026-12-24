# Use the Invoicer MCP server

Use a compatible assistant to look up invoices, create drafts and record payments received.

## Connect to Invoicer

1. Open [Invoicer](https://invoicer.phooey.foo/) and, if prompted, sign in through `account.phooey.foo` for hosted Invoicer. Choose the business you want to connect.
2. Open **API & MCP → MCP setup**.
3. Copy the server address: `https://invoicer.phooey.foo/mcp`.
4. Choose **Create key**.

![Invoicer API and MCP setup tab with server address and Create key](../assets/invoicer-mcp-settings.png)

**Where to click:** ① MCP setup → ② Copy address → ③ Create key.

## Choose key access

1. Enter a descriptive key name.
2. Select **Read only** for searching invoices and customers, or **Read and write** if changes are necessary.
3. Choose **Create key**, then copy the secret and store it securely. Invoicer only displays the full secret once.
4. In your remote Streamable HTTP MCP client, paste the server address and select Bearer authentication. Use `Authorization: Bearer YOUR_API_KEY` when a header is required.

![Invoicer Create API key dialog with name, access and Create key highlighted](../assets/invoicer-mcp-key.png)

**Where to click:** ① Key name → ② Access → ③ Create key.

The key grants access to the selected business only. It cannot manage keys or create businesses. Invoicer does not currently support OAuth; use an MCP client with custom Bearer credential support. The [ChatGPT OAuth custom connection](../mcp.md#connect-from-chatgpt) does not apply to this endpoint.

## Try these requests

- “List overdue invoices for this business. Do not modify anything.”
- “Create an invoice draft for a fictional customer, with two hours of consulting at $100 per hour. Do not issue it.”
- “Find invoice 2026-010 and tell me the remaining balance.”

For clients using tool names directly, use `list_invoices`, `get_invoice` and `list_customers` for read requests. Write access allows `create_invoice`, `update_invoice` and `record_payment`, among other tools. Draft creation does not issue an invoice, and recording a payment does not move money. Check invoice details before issuing.

## Disconnect

Open **API & MCP → API keys**, find the named key, and choose **Revoke**. Confirm the action and remove the key from your client.

If self-hosted, use your app’s MCP setup address, which may include an installation-specific path such as `/invoicer/mcp`.
