# Connect your bank to Budget

Before starting, [set up SimpleFIN Bridge](../simplefin.md) and copy a new setup token. Only the household Owner can configure bank syncing.

## Connect the account

1. Open **Settings → Connections → Bank sync**.
2. Select **SimpleFIN**.
3. Paste the one-time **SimpleFIN setup token** and select **Connect SimpleFIN**.
4. When the list appears, select only the accounts you want to share with this household.

## Choose and map accounts

![Illustration of selecting two example accounts, mapping to an existing account or a new account, and choosing an import start date](../assets/budget-simplefin-select.svg)

*Illustration with fictional accounts; the actual screen may differ.*

**Where to click:** ① Select and map checking. ② Select and map the credit card. ③ Leave unwanted accounts unselected. ④ Choose Start importing on. ⑤ Save and sync.

For each selected account, choose **Import into**. Map it to the corresponding existing Budget account (in the same currency), or select **New account**. Don't map two different bank accounts to the same Budget account.

Choose **Start importing on**. Budget defaults to approximately 90 days ago; change the date if you want another period. Your bank may not provide history that far back.

Select **Save and sync**. When it finishes, check **Accounts** and your recent transactions. All household members can see the imported data, subject to their access.

## Manage the connection

- **Manage accounts** to change the selected accounts or **Find accounts again** after adding an institution in SimpleFIN.
- **Refresh now** to request another sync. Check the last successful sync and job history.
- **Pause bank sync** to stop future imports without deleting existing transactions.
- **Disconnect**, then **Confirm disconnect**, to remove the connection. Your existing imported records remain. Revoke the app's access in SimpleFIN Bridge when appropriate.

Don't share setup tokens. See [troubleshooting](../troubleshooting.md#bank-sync) if the connection fails.
