import type { Feature } from "./catalog.ts";
import { simpleFinCoverage, simpleFinPrice } from "./features.ts";

export const financeFeatures: Feature[] = [
  {
    slug: "import-transactions",
    name: "Import transactions",
    title: "Import a CSV",
    summary:
      "Already have your transactions in a spreadsheet? You can import them one account at a time.",
    demo: "transactions",
    image: "finance-transactions",
    alt: "Imported transactions and their categories",
    steps: [
      [
        "Save a CSV",
        "Keep the column names. A $42.50 expense should read −42.50 and a $1,200 deposit should read 1200.00.",
      ],
      [
        "Match the columns",
        "Go to Transactions → Import. Pick your file and account. Match the date, description and amount. Check any categories you’re bringing over.",
      ],
      [
        "Check your tags",
        "Leave Tags unmapped to tag everything as Business. Want to skip tags entirely? Map an empty Tags column.",
      ],
      [
        "Preview the import",
        "Click Preview import. Fix any errors, skip duplicates and import the rows you want. Compare the total with your CSV.",
      ],
    ],
    questions: [
      [
        "Can I import from Tiller?",
        "Yes. Save a copy of the Transactions sheet as a CSV for each account.",
      ],
      [
        "How big can my CSV be?",
        "Up to 5,000 rows and 1.5 MB. If you split it, include headers in each file.",
      ],
      [
        "How do I handle refunds?",
        "Check the transaction type. A refund can be a positive expense so it reduces what you spent.",
      ],
    ],
    help: "import-csv/",
    related: "bank-sync",
  },
  {
    slug: "bank-sync",
    name: "Bank sync",
    title: "Sync your business accounts",
    summary:
      "Use SimpleFIN to import new transactions. You can fill in older ones with a CSV.",
    demo: "transactions",
    image: "finance-transactions",
    alt: "Transactions from your business accounts",
    steps: [
      [
        "Check your bank first",
        [
          ...simpleFinCoverage,
          "Already imported through June 30? Start syncing July 1.",
        ],
      ],
      [
        "Connect your accounts",
        "Go to Accounts → Connect a bank. Paste a new setup token and click Connect SimpleFIN. Pick your accounts, choose the start and end dates and click Import selected.",
      ],
      [
        "Fill in missing months",
        "Open Sync a date range, choose your start and end dates and click Sync range. Use Check available history to see how far back your bank goes.",
      ],
    ],
    questions: [
      [
        "Does bank sync cost extra?",
        simpleFinPrice + " Manual entries and CSV imports are included.",
      ],
      [
        "How do I add a new card?",
        "Add it in SimpleFIN Bridge. In phooey! finance, open Manage accounts, click Refresh list, select the card and click Save & sync.",
      ],
      [
        "Can I stop syncing and keep my transactions?",
        "Yes. Open Manage accounts and click Disconnect. If you’re just changing accounts, leave the delete option unchecked.",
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
      "Paying off your card shouldn’t count as a second expense. Here’s how to link the two sides.",
    demo: "transactions",
    image: "finance-overview",
    alt: "Monthly income, expenses and profit",
    steps: [
      [
        "Link a card payment",
        "In Transactions, open the withdrawal and click Link the other side. Check the card, date and amount, then click Confirm link.",
      ],
      [
        "Split a reimbursement",
        "A client paid you back $100 for a $65 train ticket and part of a $120 hotel bill. Open the deposit and click Split and link. Select both expenses and put $35 toward the hotel.",
      ],
      [
        "Check the math",
        "Click Save and link. You spent $85 on the hotel. All three transactions stay in your records.",
      ],
    ],
    questions: [
      [
        "Are transfers linked automatically?",
        "No. You confirm the suggestions in Transfer matches.",
      ],
      [
        "Can I undo a link?",
        "Yes. Open a linked transaction and click Unlink all.",
      ],
      [
        "What can I link?",
        "Up to 30 other posted transactions in the same currency, even in the same account. They can’t already be split or linked.",
      ],
    ],
    help: "link-transactions/",
    related: "receipts",
  },
  {
    slug: "receipts",
    name: "Receipt attachments",
    title: "Attach a receipt",
    summary: "Save a photo or PDF with the purchase so you can find it later.",
    demo: "transactions",
    image: "finance-transactions",
    alt: "Receipts next to each purchase",
    steps: [
      [
        "Find the purchase",
        "Search by payee in Transactions. Paid cash? Save the transaction first.",
      ],
      [
        "Add the receipt",
        "Open Receipts & invoices → Add files. Choose a photo from your phone or a PDF from your email.",
      ],
      [
        "Check the photo",
        "Click the filename. Can you read the total? Does it match the charge?",
      ],
    ],
    questions: [
      [
        "How big can the file be?",
        "Up to 20 MB per stored file. Adjust photo settings under Settings → Receipt & invoice storage. PDFs stay as they are.",
      ],
      [
        "Will I end up with two expenses?",
        "No. The receipt goes on the transaction you already entered.",
      ],
    ],
    help: "",
    related: "payee-rules",
  },
  {
    slug: "payee-rules",
    name: "Payee rules",
    title: "Categorize repeat purchases",
    summary:
      "Your bank calls it PAPER AND INK one day and PAPER & INK the next. You can treat them as one payee.",
    demo: "payees",
    image: "finance-payees",
    alt: "Payees and their default categories and tags",
    steps: [
      [
        "Check the names",
        "Find both descriptions in Transactions. Make sure they’re the same shop.",
      ],
      [
        "Save the payee",
        "In Payees, enter the name you want to see and add the other names your bank uses.",
      ],
      [
        "Pick a default category",
        "Usually buying printer paper? Pick Office supplies. You can still change the category when you buy a desk.",
      ],
    ],
    questions: [
      [
        "Can I track spending by project?",
        "Yes. Use a project tag. If you buy from the same shop for several projects, tag each purchase separately.",
      ],
      [
        "How do I fix several purchases at once?",
        "Open the spreadsheet view in Transactions and edit the rows there.",
      ],
    ],
    help: "",
    related: "quarterly-estimates",
  },
  {
    slug: "quarterly-estimates",
    name: "Quarterly estimates",
    title: "Check your quarterly tax estimate",
    summary:
      "See which transactions count toward your estimate and how much you’ve already paid.",
    demo: "taxes",
    image: "finance-tax",
    alt: "Quarterly estimates, payments and balances",
    steps: [
      [
        "Choose a year",
        "Open Quarterly taxes. Set Calculate through and Include tag. If you pick Business, check for missing tags and personal purchases.",
      ],
      [
        "Check your profit",
        "Compare income and expenses for the same dates. Only USD transactions count toward the estimate.",
      ],
      [
        "Record what you paid",
        "Open a quarter to see the math. Save your plan. Once you’ve paid, click Record payment to update the balance.",
      ],
    ],
    questions: [
      [
        "Why did my estimate change?",
        "Check the date, tag and any transactions you’ve imported or recategorized.",
      ],
      [
        "Does Record payment pay my taxes?",
        "No. You still need to pay and file separately.",
      ],
    ],
    help: "",
    related: "import-transactions",
  },
];
