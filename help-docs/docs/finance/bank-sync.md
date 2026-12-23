# Connect your bank to Finance

[Set up SimpleFIN Bridge](../simplefin.md) first and obtain a one-time setup token.

## Add the connection

1. Open **Settings → Connections**.
2. In **Bank connection**, paste the **SimpleFIN setup token**.
3. Select **Connect SimpleFIN**.

![Finance bank connection settings with token field and Connect SimpleFIN highlighted](../assets/finance-connections.png)

**Where to click:** ① Connections → ② Paste setup token → ③ Connect SimpleFIN.

## Select accounts and start the first sync

![Illustration of choosing bank accounts and the transaction start date](../assets/finance-simplefin-select.svg)

*Illustration with fictional accounts.*

**Where to click:** ① Check business checking. ② Check the business credit card. ③ Leave personal savings unchecked if not needed. ④ Choose Sync transactions from. ⑤ Import selected.

1. In **Accounts to import**, select the accounts you want and deselect the others.
2. Choose **Sync transactions from** to set the earliest transaction date for your first import.
3. Select **Import selected**. Wait for the sync, then review your **Accounts** and **Transactions**.

If your institution returns less history than requested, imported activity may begin later than your chosen date.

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
