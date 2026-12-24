# Connect your bank to Finance

[Set up SimpleFIN Bridge](../simplefin.md) first and obtain a one-time setup token.

## Add the connection

Open **Accounts → Connect a bank**. You can also use Account settings at the bottom of the sidebar.

![Finance Accounts with Accounts and Connect a bank highlighted](../assets/finance-bank-nav.png)

**Where to click:** ① Accounts → ② Connect a bank.

In **Connections**, paste your **SimpleFIN setup token** and select **Connect SimpleFIN**.

![Finance Connections tab with the setup token field and Connect SimpleFIN button highlighted](../assets/finance-bank-token.png)

**Where to click:** ① Connections → ② Paste setup token → ③ Connect SimpleFIN.

## Select accounts and start the first sync

![Finance account selection screen with the selected example accounts, import date and Import selected](../assets/finance-bank-select.png)

**Where to click:** ①–② Select accounts → ③ Sync transactions from → ④ Import selected.

Select only the accounts you want. Choose the earliest transaction date and select **Import selected**. When the sync finishes, review your Accounts and Transactions.

How far back the transactions go depends on your bank.

## Update or pause bank syncing

- **Refresh list** after adding banks or accounts in SimpleFIN Bridge.
- Change the selection and select **Save & sync** to import from the revised list.
- **Sync now** requests an additional refresh.
- **Pause syncing** stops future imports if you choose no accounts.
- **Disconnect** removes the connection while keeping existing records.

Leave any option to remove previously imported, unselected accounts unchecked unless you explicitly want to delete their existing records.

## Import older transactions

Open **Import older transactions**, choose a **From** date, and use **Check available history** to see what the institution can return. If the history is available, choose **Import history** and review the results. Otherwise, [import a bank CSV](import-csv.md) for the missing dates.

See also [bank sync troubleshooting](../troubleshooting.md#bank-sync).
