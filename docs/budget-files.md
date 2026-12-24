# Budget files and recovery

## Importing transactions

Owners and Editors can open Import from Transactions or Settings → Data. Add accounts first. Select the destination account, choose a file, check columns and inspect Preview. Budget accepts up to 5,000 data rows and 1.5 MB of normalized transaction data at a time. Keep related transfers and refunds together. A workbook may be up to 5 MB compressed and 24 MB expanded. Use a values-only sheet with one header row. Formulas, macros and external workbook links are unsupported.

The importer reads comma-delimited UTF-8 CSV, Excel XLSX, OFX or QFX statements with one account, basic QIF, YNAB Register.csv and Wallet by BudgetBakers exports. For Microsoft Money, use the offline converter below or export QIF. Old Excel XLS and macro-enabled XLSM files are unsupported. Check the dates, decimal notation and account currency before approving. For an unmatched category, create it first or ignore that column and use the household’s rules. Remembered column layouts store numeric positions and mapping options on the device.

Rows with existing references or a similar amount, payee and date are marked for review. Keep existing skips a row. Use imported replaces eligible manual records. Merge fills missing details and combines tags. Keep both records a separate purchase. Bank-controlled and linked records restrict replacement. Repeated purchases can be genuine. Check every highlighted item and skip invalid rows or correct the source file.

Review completed batches under Settings → Data → Import history. Preview undo shows what would be removed or restored, and which later edits stay. Unlink dependent records before undoing a batch. Replaying a job after an interruption preserves the last committed cursor.

## Offline Microsoft Money conversion

For your own **unprotected Jet-based** Money files, the optional local Java adapter uses [Jackcess](https://jackcess.sourceforge.io/) in read-only mode. It exports a separate CSV per account and splits long statements into parts. It supports ordinary posted cash entries with account IDs, signed amounts, dates, payees, categories and notes. It skips unsupported rows including investments, splits, transfers, scheduled templates, flagged activity and invalid or zero amounts. Compare the printed counts with Money. Review account names and select the matching account and currency in Budget for each file. Refer to [Money schema notes](https://github.com/kenlasko/monize/blob/main/docs/ms-money-data-model.md) for differences between releases.

Use a local copy and an empty destination path. Keep both the source and the output private. Only the CSV you select in Budget is uploaded. Protected files, unsupported Money variants and unfamiliar schemas need a QIF export from the original software. The automated fixture creates a synthetic Jet 4 database with Money-style tables. Real-world Money releases require separate compatibility checks.

Install a JDK with Java 17 or later. Run these commands from the repository root in a private working directory. Download the three dependencies once. The converter itself operates offline.

```sh
mkdir -p "$HOME/.phooey-money"
export MONEY_JARS="$HOME/.phooey-money"
curl -fsSL https://repo.maven.apache.org/maven2/com/healthmarketscience/jackcess/jackcess/4.0.7/jackcess-4.0.7.jar -o "$MONEY_JARS/jackcess-4.0.7.jar"
curl -fsSL https://repo.maven.apache.org/maven2/org/apache/commons/commons-lang3/3.18.0/commons-lang3-3.18.0.jar -o "$MONEY_JARS/commons-lang3-3.18.0.jar"
curl -fsSL https://repo.maven.apache.org/maven2/commons-logging/commons-logging/1.3.5/commons-logging-1.3.5.jar -o "$MONEY_JARS/commons-logging-1.3.5.jar"
npm --prefix apps/budget test -- tests/portable.test.ts
umask 077
java --class-path "$MONEY_JARS/*" budget/scripts/MoneyCsv.java "$HOME/Documents/Copy.mny" "$HOME/Documents/Money-export"
```

## CSV and Excel fields

Dates use YYYY-MM-DD. Amounts are signed major units in the account currency. Type is expense, income or transfer. Positive expenses can represent refunds. Pending and Excluded are true or false. Tags use JSON arrays or semicolon-separated names. Payee, Notes, Time, Method, Location, URL, Reference and Group carry transaction details.

Keep Transaction ID, Account ID, Category ID, Transfer ID, Payment ID, Refund of and Refund split together for linked records. Refund split is a zero-based index. Splits is a JSON array of category IDs, signed integer minor-unit amounts and optional tags and notes. Original currency and Original minor units travel together. CSV protects formula-like text with an apostrophe. Workbook text uses string cells. The workbook includes related Accounts, Categories and Splits sheets. Import the Transactions sheet. These files describe transactions. Use JSON for a complete budget.

## Backups and recovery

The Owner can download a JSON backup under Settings → Data. Version 2 includes category and subcategory limits, their history, envelopes, funding settings, allocations and review decisions. Budget also accepts version 1 and older unwrapped downloads. Existing savings goals require a decision before any opening amount is reserved. Recovery excludes membership, credentials, job queues, trash, undo logs, account access and billing. Store the unencrypted file privately.

Choose Merge to add missing records by ID and resolve conflicts. The current household settings stay in place. Replace applies the incoming settings and financial records, removing records absent from the backup. Check the counts and confirm the household before typing RESTORE. Budget saves a private safety copy first. A failed safety copy, changed revision or loss of Owner access stops the operation. Afterward, verify balances and reporting, remap bank feeds and check pending jobs.

File restores accept up to 15 MB in the browser. For larger datasets, use isolated database recovery as described in [operations](budget.md#backup-restore-and-deletion). Hosted recovery copies use a 30-day retention period. Configure private R2 lifecycle rules for abandoned staging files and a retention backstop. Self-hosters should set retention for the backups prefix and independently protect the database and encryption keys.
