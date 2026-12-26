# Connect your bank to Budget

Before starting, [set up SimpleFIN Bridge](../simplefin.md) and copy a new setup token. Only the household Owner can configure bank syncing.

## Connect the account

Open **Settings** from the sidebar. You can also find Bank sync on the Accounts page.

![Budget Accounts page with Settings highlighted](../assets/budget-bank-nav.png)

**Where to click:** ① Settings.

Select **Connections**, then **SimpleFIN** under Bank sync. Paste your setup token and connect.

![Budget Connections tab with the setup token field and Connect SimpleFIN button highlighted](../assets/budget-bank-token.png)

**Where to click:** ① Connections → ② SimpleFIN → ③ Paste setup token → ④ Connect SimpleFIN.

## Choose and map accounts

![Budget account selection with example bank accounts, account mapping, start date and Save and sync](../assets/budget-bank-select.png)

**Where to click:** ①–② Select accounts → ③ Import into → ④ Start date and End date → ⑤ Save and sync.

For each selected account, choose its destination in **Import into**. Match it to an existing Budget account in the same currency, or select **New account**. Don't map two bank accounts to the same destination.

Choose a **Start date** and **End date** for the first import. Budget defaults to the past 90 days through today. Available history depends on your bank.

Select **Save and sync**, then check your accounts and recent transactions. All household members can see the imported records, subject to their access.

Budget requests up to 44 days at a time for all selected accounts together. It uses shorter batches if a response is too large. **Latest sync** shows how many batches have finished. You can close the page while the import runs.

If you see **Waiting**, Budget has saved your progress and will retry automatically at the time shown. For an older sync marked **Failed** with “Too many refreshes,” choose **Resume sync** once. Keep your existing account links.

## Sync a date range

Open **Sync a date range**, choose the **Start date** and **End date**, then select **Sync range**. Budget includes both dates in the household time zone. Choose the same date twice for a single day. This only affects this import. Automatic sync continues to bring in new transactions.

## Set automatic sync times

In **Settings → Connections**, the Owner can change both **Automatic sync** times. Budget checks hourly and syncs during the selected hours. The defaults are 06:00 and 18:00 UTC. The controls show your device’s local time. The saved UTC hours stay fixed when daylight saving time changes. For one sync per day, choose **Once daily** in the second menu.

Scheduled bank updates pause after the Owner has been away from Budget for seven days. Opening Budget resumes the schedule. If the last attempt was at least 12 hours ago, Budget also checks for new transactions when the Owner returns. A sync already in progress keeps its place.

## Manage the connection

- **Manage accounts** to change the selected accounts or **Find accounts again** after adding an institution in SimpleFIN.
- **Refresh now** to request another sync. Check the last successful sync and job history.
- **Pause bank sync** to stop future imports without deleting existing transactions.
- **Manage accounts → Disconnect**, then **Confirm disconnect**, to remove the connection. Your existing imported records remain. Revoke the app's access in SimpleFIN Bridge when appropriate.

Don't share setup tokens. See [troubleshooting](../troubleshooting.md#bank-sync) if the connection fails.
