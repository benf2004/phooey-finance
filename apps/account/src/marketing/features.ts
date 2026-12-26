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
    title: "Import transactions from a bank or budgeting app",
    summary:
      "Start with the history you already have. Import a bank statement, a YNAB register or a Wallet CSV, then check dates, amounts and duplicates before saving.",
    demo: "transactions",
    image: "budget-transactions",
    alt: "Budget transaction register showing dates, payees, categories and amounts",
    steps: [
      [
        "Choose a file and an account",
        "Open Transactions → Import as an Owner or Editor. Pick one account and start with a month of activity. Budget reads CSV, Excel (.xlsx), OFX, QFX and QIF files. If a workbook has several sheets, choose the one with the transactions.",
      ],
      [
        "Match the columns",
        "For a CSV, check which columns hold the date, payee and amount. If 03/04 means April 3 on your statement, choose DD/MM/YYYY. A $42.50 grocery purchase should appear as −$42.50. Reverse the signs if your bank lists expenses as positive.",
      ],
      [
        "Check for overlap",
        "Choose Preview transactions. If a card purchase already arrived through bank sync, compare the date, payee and amount. Keep the existing entry if it matches. Two identical bus fares on the same day might both be real.",
      ],
      [
        "Compare the totals",
        "Import the selected rows and check the result against the statement. When a checking withdrawal paid a credit card bill, link it to the card payment so it doesn’t count as another expense.",
      ],
    ],
    questions: [
      [
        "Which file do I need from my old app?",
        "Use the transaction register from YNAB or the CSV records export from Wallet by BudgetBakers. Separate multiple accounts before importing. Keep the original export for your records.",
      ],
      [
        "How much can I import at once?",
        "Keep each batch within 5,000 rows and 1.5 MB of data. Split longer histories by date and repeat the column headers in each file.",
      ],
      [
        "Can I reuse the column settings?",
        "In your own household, select Remember these columns on this device. Check the mapping again if your bank changes its export format.",
      ],
    ],
    help: "import-csv/",
    related: "shared-expenses",
  },
  {
    slug: "bank-sync",
    name: "Bank sync",
    title: "Choose which accounts to sync",
    summary:
      "Connect selected accounts through SimpleFIN, set a starting date and decide when Budget checks for new transactions. You can still enter cash purchases by hand.",
    demo: "transactions",
    image: "budget-transactions",
    alt: "Transactions across accounts in the Budget register",
    steps: [
      [
        "Check your bank first",
        [
          ...simpleFinCoverage,
          simpleFinPrice,
          " The household Owner connects it under Settings → Connections using a new setup token.",
        ],
      ],
      [
        "Pick a destination for each account",
        "Match each selected bank account to an existing account in the same currency or choose New account. If you already imported through October 31, start on November 1. Choose Save and sync and review the first transactions.",
      ],
      [
        "Set your own schedule",
        "Choose two automatic sync hours in Settings, or pick the same hour twice for one daily check. The controls display local time. The underlying hours stay fixed in UTC, so your local schedule can shift with daylight saving time.",
      ],
    ],
    questions: [
      [
        "What if a long import pauses?",
        "Latest sync shows progress. A Waiting status means Budget saved its place and will retry. You can close the page while it works.",
      ],
      [
        "Will it sync while I’m away?",
        "Scheduled updates pause after the Owner has been away for seven days. Opening Budget as the Owner resumes them.",
      ],
      [
        "What happens if I disconnect?",
        "Previously imported transactions stay in Budget. Pause sync to stop new imports temporarily, or disconnect and revoke access in SimpleFIN Bridge.",
      ],
    ],
    help: "bank-sync/",
    related: "import-transactions",
  },
  {
    slug: "spending-limits",
    name: "Spending limits",
    title: "See what’s left for groceries",
    summary:
      "Set limits for the categories you care about. Each purchase updates what’s left in that category and in the larger group it belongs to.",
    demo: "budget",
    image: "budget-plan",
    alt: "Spending limits with amounts spent, rollover and remaining balances",
    steps: [
      [
        "Start with the right period",
        "Open Budget → Set up budget, or Period & accounts if you already have a plan. Choose the start of the period and the accounts that should count. Include the credit card you use at the store.",
      ],
      [
        "Give one category a limit",
        "Choose New limit and set Food to $500. Add a $300 limit for Groceries under Food. Those $300 are part of the $500 total, leaving room for restaurants and other meals.",
      ],
      [
        "Follow a $42.50 purchase",
        "Categorize the first store receipt as Groceries. You now have $257.50 left for groceries and $457.50 left for all food. The larger total includes the purchase once.",
      ],
      [
        "Handle an unusual month",
        "Hosting a family dinner? Use a period adjustment to raise the limit just for this month. Review rollover settings separately if you want leftover amounts or overspending to carry forward.",
      ],
    ],
    questions: [
      [
        "Do I have to budget every category?",
        "No. Start with the categories where a limit would change a spending decision. You can still record other purchases.",
      ],
      [
        "Does scheduling a bill count as spending?",
        "A scheduled bill helps you plan ahead. Check posted transactions for actual spending.",
      ],
    ],
    help: "create-a-budget/",
    related: "bank-sync",
  },
  {
    slug: "shared-expenses",
    name: "Shared expenses",
    title: "Count only your share of the bill",
    summary:
      "You paid $90 for dinner and two friends each sent you $30. Link the payments to the original charge so your spending shows the $30 you covered.",
    demo: "transactions",
    image: "budget-reports",
    alt: "Budget reports showing how spending breaks down by category",
    steps: [
      [
        "Find the original payment",
        "Wait for the dinner charge and both reimbursements to post. Open the charge in Activity and choose Split and link. You can also select the records together in the register.",
      ],
      [
        "Match both deposits",
        "Select the two $30 payments. Check the amount beside each one and confirm that the remaining $30 belongs in your spending. Review the total on the Link button before saving.",
      ],
      [
        "Check the result",
        "Your bank still shows the full $90 charge and both deposits. Budget excludes the linked $60 from spending and income, leaving $30 in the dining category. Your account balances stay the same.",
      ],
    ],
    questions: [
      [
        "Can I link payments in the same account?",
        "Yes. Select up to 30 posted payments in the same currency. Each must be unsplit and unlinked.",
      ],
      [
        "What if I picked the wrong deposit?",
        "Open a member of the group, choose Unlink all, then select the correct payments and link them again.",
      ],
      [
        "How do I handle a card payment?",
        "When money moves between your own accounts, use Link the other side on the matching transactions. Check the date and amount before linking.",
      ],
    ],
    help: "link-transactions/",
    related: "household-sharing",
  },
  {
    slug: "household-sharing",
    name: "Household sharing",
    title: "Share a budget with your household",
    summary:
      "Give someone a view of your household’s spending or let them help categorize purchases and import statements. Everyone sees the same records.",
    demo: "budget",
    image: "household",
    alt: "Household overview with upcoming payments and recent activity",
    steps: [
      [
        "Decide what belongs in the household",
        "A Viewer can read all household records and reports. If you only want to share rent, groceries and utilities, keep unrelated accounts and purchases outside the household.",
      ],
      [
        "Choose the right role",
        "In Settings → Household & sharing, the Owner can invite a member. Pick Viewer for someone who wants to check the numbers. Pick Editor for someone who also needs to update records or import statements.",
      ],
      [
        "Keep access up to date",
        "The Owner manages members, bank connections and backups. Review outstanding invitations and revoke unused links. When a member leaves, removing their access keeps their past entries in the household.",
      ],
    ],
    questions: [
      [
        "Does everyone need to connect the bank?",
        "No. The Owner selects and connects accounts once. Other household members can see the imported records.",
      ],
      [
        "Can I share a single category?",
        "Access applies to the household. A spending limit or report filter doesn’t restrict what another member can see.",
      ],
    ],
    help: "",
    related: "spending-limits",
  },
];
