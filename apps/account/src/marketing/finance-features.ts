import type { Feature } from "./catalog.ts";
import { simpleFinCoverage } from "./features.ts";

export const financeFeatures: Feature[] = [
  {
    slug: "import-transactions",
    name: "Import transactions",
    title: "Import a bank or spreadsheet CSV",
    summary:
      "Bring a month of business transactions into Finance. Match the columns, catch duplicate entries and check your totals before moving on to the next account.",
    demo: "transactions",
    image: "finance-transactions",
    alt: "Finance transaction register with accounts, amounts and categories",
    steps: [
      [
        "Start with one account",
        "Export the rows for one bank account or card. Keep the column headers and use signed amounts. A $42.50 supply purchase should read −42.50 and a $1,200 client payment should read 1200.00.",
      ],
      [
        "Map your columns",
        "Open Transactions → Import. Choose the CSV and destination account, then match the date, description and amount fields. If you’re bringing categories over from a spreadsheet, check their names against the categories in Finance.",
      ],
      [
        "Decide which tags to keep",
        "Finance applies the Business tag when you leave Tags unmapped. To bring in rows without tags, map an empty Tags column. That distinction matters when you filter reports or estimates by tag.",
      ],
      [
        "Review the preview",
        "Select Preview import. Check a purchase and a deposit, fix invalid rows and skip anything already in the register. Import the selected rows, then compare the month’s totals against the original file.",
      ],
    ],
    questions: [
      [
        "Can I use a Tiller spreadsheet?",
        "Save a copy of the Transactions sheet as CSV. Separate accounts first and keep the original workbook for formulas, balances and custom reports.",
      ],
      [
        "How large can each file be?",
        "Keep each CSV within 5,000 rows and 1.5 MB. For a longer history, split by date and repeat the headers.",
      ],
      [
        "What about refunds?",
        "A refund can be a positive expense. Check its transaction type in addition to the amount so it reduces spending instead of increasing sales.",
      ],
    ],
    help: "import-csv/",
    related: "bank-sync",
  },
  {
    slug: "bank-sync",
    name: "Bank sync",
    title: "Bring bank activity into your ledger",
    summary:
      "Connect the accounts you use for work through SimpleFIN. Choose when imports start and fill in earlier months with CSV files if your bank’s history falls short.",
    demo: "transactions",
    image: "finance-transactions",
    alt: "Transactions from several accounts in the Finance register",
    steps: [
      [
        "Choose a starting date",
        [
          ...simpleFinCoverage,
          "Then check which dates your ledger already covers. If a CSV includes everything through June 30, start the new connection on July 1.",
        ],
      ],
      [
        "Connect your accounts",
        "Open Accounts → Connect a bank. In Connections, paste a new SimpleFIN setup token and select Connect SimpleFIN. Choose the accounts you need, set Sync transactions from and select Import selected.",
      ],
      [
        "Review the first import",
        "Compare the oldest and newest entries against your bank statement. For a missing month, open Import older transactions, choose a From date and select Check available history. Use Import history if the bank has it.",
      ],
    ],
    questions: [
      [
        "Is bank sync included in the plan?",
        "SimpleFIN bills separately at $1.50 a month. Manual entries and CSV imports are included with Finance.",
      ],
      [
        "What happens if I add a business card?",
        "Add it in SimpleFIN Bridge first. Use Refresh list in Finance, select the new card and choose Save & sync.",
      ],
      [
        "Can I stop importing without losing records?",
        "Yes. Disconnect keeps your existing records. If you change your selection, leave the option to delete previously imported accounts unchecked.",
      ],
    ],
    help: "bank-sync/",
    related: "transfers",
  },
  {
    slug: "transfers",
    name: "Transfers & reimbursements",
    title: "Match transfers and reimbursements",
    summary:
      "Connect the two sides of a card payment or match part of a purchase to a reimbursement. Keep the original bank amounts visible while counting only the uncovered amount in reports.",
    demo: "transactions",
    image: "finance-overview",
    alt: "Finance overview comparing monthly income, expenses and net profit",
    steps: [
      [
        "Match a card payment",
        "Open the checking withdrawal in Transactions and choose Link the other side. Find the corresponding card payment, compare the accounts, dates and amounts, then choose Confirm link. The original card purchases still count.",
      ],
      [
        "Match part of a bill",
        "Suppose a client reimbursed $100 for a $65 train ticket and part of a $120 hotel bill. Open the deposit, choose Split and link, select both expenses and enter $35 beside the hotel bill.",
      ],
      [
        "Check the remainder",
        "Review the $100 total and choose Save and link. The remaining $85 stays in the hotel category. The register still shows the original ticket, hotel charge and deposit, so you can reconcile all three.",
      ],
    ],
    questions: [
      [
        "Will Finance match similar amounts on its own?",
        "Transfer matches suggests pairs. You decide which entries belong together and confirm the link.",
      ],
      [
        "Can I correct a group?",
        "Open any member and choose Unlink all. That restores the original classifications so you can select different entries.",
      ],
      [
        "Which transactions qualify?",
        "Split and link supports up to 30 other posted, unsplit and unlinked transactions in the same currency. They can be in the same account.",
      ],
    ],
    help: "link-transactions/",
    related: "receipts",
  },
  {
    slug: "receipts",
    name: "Receipt attachments",
    title: "Keep receipts with the purchase",
    summary:
      "Attach an image or PDF to the transaction it explains. When you need to check a charge, open the original document from the same row.",
    demo: "transactions",
    image: "finance-transactions",
    alt: "Finance transaction list with receipt controls beside each purchase",
    steps: [
      [
        "Find the right charge",
        "Search Transactions for the payee and check the date, amount and account. If you’re entering a cash purchase, save the transaction first so there’s a record to attach the receipt to.",
      ],
      [
        "Attach the document",
        "Open Receipts & invoices and choose Add files. Add a phone photo of the store receipt or the PDF a vendor emailed you. Finance uses your photo optimization settings and keeps PDFs unchanged.",
      ],
      [
        "Check it before moving on",
        "Select the filename to preview it. Make sure the total is readable and the document matches the purchase. If you also paid a separate shipping charge, check which row each document belongs to.",
      ],
    ],
    questions: [
      [
        "How large can a receipt be?",
        "The limit is 20 MB per stored file. Check Receipt & invoice storage in Settings for photo options.",
      ],
      [
        "Does attaching a receipt create another expense?",
        "The file belongs to the saved transaction. There’s no need to enter the purchase again.",
      ],
    ],
    help: "",
    related: "payee-rules",
  },
  {
    slug: "payee-rules",
    name: "Payee rules",
    title: "Recognize repeat purchases",
    summary:
      "Give a recurring vendor one recognizable name and choose the category and tags to use when future charges arrive.",
    demo: "payees",
    image: "finance-payees",
    alt: "Saved payees with their default categories and tags",
    steps: [
      [
        "Compare bank descriptions",
        "Look for different names for the same vendor in Transactions. A card statement might say PAPER AND INK while a bank feed uses PAPER & INK. Check that both refer to the same shop.",
      ],
      [
        "Save the payee",
        "Open Payees and save the display name you want in your ledger. Add the alternate names you’ve verified. Keep distinct vendors separate even when their descriptions share a word.",
      ],
      [
        "Choose useful defaults",
        "Set the usual category, such as Office supplies, and add a tag if it applies consistently. Check the next purchase in Transactions. A new desk may need a different category than printer paper.",
      ],
    ],
    questions: [
      [
        "Can I group spending by project?",
        "Use a tag for the project. If one vendor serves several projects, choose the tag on individual purchases instead of making it a payee default.",
      ],
      [
        "How can I correct several rows?",
        "Switch Transactions to the spreadsheet view, correct the affected rows and review the filtered result.",
      ],
    ],
    help: "",
    related: "quarterly-estimates",
  },
  {
    slug: "quarterly-estimates",
    name: "Quarterly estimates",
    title: "Review quarterly tax estimates",
    summary:
      "Choose which transactions feed the estimate, inspect the calculation for each quarter and track payments you’ve already made outside Finance.",
    demo: "taxes",
    image: "finance-tax",
    alt: "Quarterly estimates with payment status and unpaid balances",
    steps: [
      [
        "Set the scope",
        "Open Quarterly taxes. Choose the tax year, set Calculate through and check Include tag. If you select Business, review the matching transactions for missing tags or personal charges before relying on the total.",
      ],
      [
        "Check the underlying profit",
        "Compare the included income and expenses with the ledger for the same period. Finance uses USD records for the estimate. A foreign-currency account can appear in your ledger without contributing to this calculation.",
      ],
      [
        "Review each quarter",
        "Open a quarter to inspect its calculation. Save the plan when the assumptions look right. After you pay outside Finance, use Record payment to keep the unpaid estimate current.",
      ],
    ],
    questions: [
      [
        "Why did the estimate change?",
        "Compare the cutoff date, selected tag and underlying transactions. A new import or a corrected category can change the profit used in the plan.",
      ],
      [
        "Does Record payment send money?",
        "No. It updates your records. Finance doesn’t file a return or send a tax payment.",
      ],
    ],
    help: "",
    related: "import-transactions",
  },
];
