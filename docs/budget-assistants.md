# Budget assistant connections

Open Settings → Connections in the household you want to share. The page shows the complete MCP address. A connection can read the entire household. Keep a separate connection for each assistant so it can be revoked independently.

| Installation | Streamable HTTP | Discovery |
| --- | --- | --- |
| Hosted or standalone | `/mcp` | `/.well-known/oauth-protected-resource/mcp` |
| Self-hosted suite | `/budget/mcp` | `/.well-known/oauth-protected-resource/budget/mcp` |

The suite's Finance connection continues to use `/mcp`. Each product has its own authorization records. Budget credentials work only at the Budget address.

## Connect

1. In an MCP client, select the HTTP transport and enter the Budget URL. OAuth clients can discover the issuer from a 401 challenge. Use a public client, an exact HTTPS or loopback redirect, authorization code, S256 PKCE and the full endpoint URL as the resource at authorization and exchange.
2. Sign in to Budget. Check the household, client name and return address before consenting. Decline if any detail is unexpected. New connections are read-only by default. Select any write permissions the assistant needs. OAuth connections and private tokens expire after 90 days by default. You can choose any whole number from 1 to 365 days.
3. For a client with bearer authentication, use **New token**, set the same permissions and copy the token once. Store it in the client's secret store. Never put it in a URL or a shared configuration file.
4. Review recent activity and last use in Connections. **Revoke** blocks subsequent calls immediately. Expired clients need a new authorization.

## Permissions

| Grant | Allowed changes |
| --- | --- |
| `budget:read` | Read household data and preview a rule |
| `transactions:write` | Create or edit entries, categorize, transfer, link transfers or move purchases to trash |
| `categories:write` | Edit, archive or restore categories. Replacement also needs permission for the records it changes. |
| `rules:write` | Save rules. Applying a rule to past activity also requires transaction access |
| `targets:write` | Save recurring or one-period targets |
| `schedules:write` | Save scheduled items |

Write permissions let assistants make changes immediately, including bulk edits. An assistant with transaction access can move multiple transactions to the trash. You can restore those entries in Budget. This also applies to existing write grants, which keep their original permissions and expiration dates.

The current membership and role still apply. Viewers can only read. Household membership, account deletion, credentials, restores and billing stay in the app.

## Tool behavior

Start with `budget_accounts` to identify currencies and account IDs. The other read tools are `budget_transactions`, `budget_balances`, `budget_categories`, `budget_payees`, `budget_tags`, `budget_rules`, `budget_budgets`, `budget_named_budgets`, `budget_envelopes`, `budget_funding_reviews`, `budget_schedules`, `budget_goals`, `budget_reports`, `budget_holdings` and `budget_jobs`. Page through lists with `offset` and `limit` up to 100. Ledger amounts are signed integer minor units. A dollar is 100, a yen is 1 and a Bahraini dinar is 1,000. Dates use the household calendar.

Use `budget_named_budgets` for period totals and member categories. The existing `budget_budgets` tool keeps its category view. Use `budget_envelopes` for current balances and `budget_funding_reviews` for pending decisions. A suggested contribution has no effect until approved. The targets permission cannot reserve cash. Approve, skip or adjust contributions in Plan.

Use `budget_preview_rule` for before and after rows. For writes, call `budget_change` with the latest revision, a distinct request key and the actions in the [Budget model](../apps/budget/src/model.ts). For example, this request previews a category change using fictional IDs.

```json
{
  "revision": 42,
  "requestKey": "sample-edit-42",
  "preview": true,
  "actions": [
    { "kind": "categorize", "ids": ["purchase-a", "purchase-b"], "categoryId": "food" }
  ]
}
```

With `preview: true`, Budget returns the before and after totals, changed transaction count and up to 100 sample rows without saving. Omit `preview` to apply up to 100 actions in one request. The connection needs permission for every action. Budget saves the batch together without a separate confirmation in Settings.

If a response is lost, retry with the same request key, revision and actions. A changed payload with the same key is rejected. If the revision is stale, read the latest records before submitting a new request. Older requests containing `approvalId` are rejected.

## Manage categories

Read `budget_categories` with an optional `categoryId` or `search`. Results include archived categories. Use the returned revision in `budget_change`. Existing connections need a new grant with **Edit categories**.

- Rename with `{"kind":"category","value":{"id":"food","name":"Groceries"}}`. Unspecified fields stay unchanged. A parent move accepts an optional period start in `effective`. Use `parentId: null` to move to the top level.
- Archive with `{"kind":"category","value":{"id":"food","archived":true}}` to keep historical transactions in place. Use `false` to restore it. Move active plan assignments, rules and scheduled items first.
- Replace with `{"kind":"removeCategory","id":"bakery","replace":"food"}` to move references across all dates and archive the old name for historical plans. This requires `transactions:write` and `targets:write` alongside `categories:write`. Referenced rules and scheduled items also require `rules:write` and `schedules:write` respectively.

Edit each category once per batch. Preview first and review `categoryChanges` for before and after records. The separate `changedCount` counts transactions only.

## Operational details

Apply Budget migrations through 0006 and hosted control migrations through 0013. The hosted portal handles the sign-in handoff. Keep the app and marketing domains separate. The suite forwards only Budget cookies and passes authorization headers only to the Budget MCP transport. Store authorization secrets outside financial backups. Activity records contain the connection label, operation and time, with 90 days of history. The Worker removes expired grants and pending requests on its schedule.

The local integration harness exercises OAuth discovery, a rejected verifier, successful authorization, one-time exchange, expiration limits, a 36-row edit, moving transactions to trash, role changes, retries and revocation. Use disposable local or staging data for these checks.
