# Import transactions from CSV

Bring bank statements or exported ledger transactions into Finance.

## 1. Prepare your CSV

Download your statement as CSV. Include column headers and signed decimal amounts. Negative values are expenses and positive values are income. A positive expense can represent a refund if the appropriate transaction type is specified.

```csv
Date,Description,Amount
2026-12-10,Office supplies,-42.50
2026-12-11,Client payment,1200.00
```

## 2. Select an account and map columns

Open **Transactions → Import**, or find **Import transactions** under Settings. Choose your destination account and upload the file. Map the date, description, and amount fields, plus any optional fields you want to keep.

![Finance import dialog highlighting file, destination, column mapping and Preview import](../assets/finance-csv.png)

**Where to click:** ① Choose File → ② Import into account → ③ Map date, description, and amount → ④ Preview import.

The import accepts up to 5,000 rows or 1.5 MB per file. Split larger files and select the correct account each time.

If you do not map a Tags column, Finance assigns the default Business tag. To import without tags, map a Tags column with empty values. Make sure optional category mappings correspond to your existing categories.

## 3. Preview and confirm

1. Select **Preview import**.
2. Check the detected transactions, fix invalid rows or incorrect mappings, and skip duplicates where appropriate.
3. Select **Import [number] transactions**.
4. Review the transactions and totals after import.

If you're replacing an existing ledger, keep its original export or backup until you have verified the new records. A transaction CSV is not the same as a full ledger backup.
