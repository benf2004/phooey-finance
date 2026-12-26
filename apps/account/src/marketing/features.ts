import type { Feature } from "./catalog.ts";

export const simpleFinPrice =
  "SimpleFIN costs an additional $1.50 a month (or $15/yearly).";

export const simpleFinCoverage = [
  {
    label: "Search for your bank",
    href: "https://beta-bridge.simplefin.org/search-institutions",
  },
  " before subscribing to ",
  { label: "SimpleFIN Bridge", href: "https://beta-bridge.simplefin.org/" },
  ". ",
] as const;

export const features: Feature[] = [
  {
    slug: "import-transactions",
    name: "Import transactions",
    title: "Import your transactions",
    summary:
      "Already tracking your spending? You can bring your history with you from your bank, YNAB or Wallet.",
    demo: "transactions",
    image: "budget-transactions",
    alt: "Dates, payees and amounts for each purchase",
    steps: [
      [
        "Pick a file",
        "As an Owner or Editor, go to Transactions → Import. Choose one account and upload a CSV, Excel (.xlsx), OFX, QFX or QIF file.",
      ],
      [
        "Check the columns",
        "Match the date, payee and amount. If you spent $42.50, you should see −$42.50. Reverse the signs if you need to.",
      ],
      [
        "Skip duplicates",
        "Click Preview transactions. Already synced a purchase? Skip it. Two bus rides for the same fare? Keep both.",
      ],
      [
        "Check your total",
        "Import the rows you want and compare the total with your statement.",
      ],
    ],
    questions: [
      [
        "What do I export?",
        "Use the transaction register in YNAB or the records CSV in Wallet by BudgetBakers. Split the file by account.",
      ],
      [
        "How big can the file be?",
        "Up to 5,000 rows and 1.5 MB. If you split it, keep the headers in each file.",
      ],
      [
        "Do I have to match the columns every time?",
        "No. In your own household, select Remember these columns on this device.",
      ],
    ],
    help: "import-csv/",
    related: "shared-expenses",
  },
  {
    slug: "bank-sync",
    name: "Bank sync",
    title: "Sync your bank accounts",
    summary:
      "Pick which accounts to sync and how often. You can still enter cash purchases by hand.",
    demo: "transactions",
    image: "budget-transactions",
    alt: "Transactions from multiple accounts",
    steps: [
      [
        "Check your bank first",
        [
          ...simpleFinCoverage,
          simpleFinPrice,
          " As the household Owner, paste a new setup token in Settings → Connections.",
        ],
      ],
      [
        "Pick your accounts",
        "Match each one to an account in the same currency or choose New account. Already imported through October 31? Start November 1. Click Save and sync.",
      ],
      [
        "Set a schedule",
        "Pick two times in Settings. Want one update a day? Pick the same time twice. Times are fixed in UTC, so they can shift with daylight saving time.",
      ],
    ],
    questions: [
      [
        "Why does it say Waiting?",
        "The import will pick up where it left off. You can close the page.",
      ],
      [
        "Why did sync stop?",
        "If the Owner hasn’t opened phooey! budget in seven days, sync pauses until they come back.",
      ],
      [
        "Will I lose my transactions if I disconnect?",
        "No. You can also pause sync. To revoke access, go to SimpleFIN Bridge.",
      ],
    ],
    help: "bank-sync/",
    related: "import-transactions",
  },
  {
    slug: "spending-limits",
    name: "Spending limits",
    title: "How much can I still spend on groceries?",
    summary:
      "Say you have $500 for food this month and want to spend $300 of it on groceries.",
    demo: "budget",
    image: "budget-plan",
    alt: "Spending limits and what’s left this month",
    steps: [
      [
        "Pick a start date",
        "Choose Set up budget, or Period & accounts if you’ve already started. Include the card you use for groceries.",
      ],
      [
        "Set the limits",
        "Click New limit. Give Food $500 and Groceries $300 under Food. The $300 is part of the $500.",
      ],
      [
        "Buy $42.50 in groceries",
        "Categorize the purchase as Groceries. You’ve got $257.50 left for groceries and $457.50 for food overall.",
      ],
      [
        "Adjust this month",
        "Hosting Thanksgiving? Use a period adjustment to bump up this month’s limit. Rollover controls what carries into next month.",
      ],
    ],
    questions: [
      [
        "Do I need a limit for every category?",
        "No. Pick the ones you want to keep an eye on.",
      ],
      [
        "Do scheduled bills count as spending?",
        "Only once the transactions post.",
      ],
    ],
    help: "create-a-budget/",
    related: "bank-sync",
  },
  {
    slug: "shared-expenses",
    name: "Shared expenses",
    title: "Split the dinner bill",
    summary:
      "You paid $90 for dinner and two friends sent you $30 each. Here’s how to count just your $30.",
    demo: "transactions",
    image: "budget-reports",
    alt: "Dining and other spending by category",
    steps: [
      [
        "Find the $90 charge",
        "Once all three transactions post, open the charge in Activity and click Split and link.",
      ],
      [
        "Select both $30 payments",
        "Check that the Link button shows $60, then click it.",
      ],
      [
        "Check your spending",
        "Dining shows $30. The $60 your friends sent doesn’t count as income. All three transactions stay in your account.",
      ],
    ],
    questions: [
      [
        "Can the payments be in the same account?",
        "Yes. Link up to 30 posted payments in the same currency. They can’t already be split or linked.",
      ],
      [
        "Picked the wrong payment?",
        "Open any linked transaction, click Unlink all and try again.",
      ],
      [
        "What about credit card payments?",
        "Moving money between your own accounts? Use Link the other side.",
      ],
    ],
    help: "link-transactions/",
    related: "household-sharing",
  },
  {
    slug: "household-sharing",
    name: "Household sharing",
    title: "Share your budget",
    summary: "Everyone can see what you spent. You choose who can edit it.",
    demo: "budget",
    image: "household",
    alt: "Upcoming bills and recent purchases",
    steps: [
      [
        "Choose what to share",
        "Everyone can see all the accounts and transactions in the household. Keep anything private outside it.",
      ],
      [
        "Invite someone",
        "As the Owner, go to Settings → Household & sharing. A Viewer can check the numbers. An Editor can also make changes and import statements.",
      ],
      [
        "Manage access",
        "The Owner can revoke invites and remove members. Their past entries stay put.",
      ],
    ],
    questions: [
      [
        "Do we both need to connect the bank?",
        "No. The Owner connects each account once and manages backups.",
      ],
      [
        "Can I share just one category?",
        "No. Filters only change what you’re looking at.",
      ],
    ],
    help: "",
    related: "spending-limits",
  },
];
