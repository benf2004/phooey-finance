# Import transactions from CSV

CSV files are a convenient way to bring in transaction history when bank sync is unavailable.

## Prepare the file

Download a transaction CSV from your institution. A small example is below. Each row should represent one transaction. Expenses are negative, income is positive.

```csv
Date,Description,Amount
2026-12-10,Groceries,-42.50
2026-12-11,Paycheck,1200.00
```

## Import

1. Open **Transactions → Import** as an Owner or Editor.

![Transactions page with the Import button highlighted](../assets/budget-transactions.png)

   **Where to click:** ① Transactions → ② Import. ③ Review the transaction list when the import finishes.
2. Choose the destination account, select your CSV file, and review the column mappings.
3. Select **Preview transactions**.
4. Review the preview. Check the signs, dates, and duplicates, then select the desired rows.
5. Select **Import [number] transactions**. Wait for the job to finish and check the import history.

Import one bank account at a time. For large files, split them into parts of no more than 5,000 rows or 1.5 MB. Check for duplicate transactions if the date range overlaps an earlier import or bank sync.

[Link matching transfers](link-transactions.md) when both sides have been imported.
