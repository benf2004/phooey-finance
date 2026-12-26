// Reviewed against the linked first-party pages. Recheck prices and export
// instructions together before changing a comparison's review date.
import type { Comparison } from "./catalog.ts";

export const comparisons: Comparison[] = [
  {
    slug: "ynab",
    name: "YNAB",
    reviewed: "2026-12-25",
    summary:
      "YNAB helps you assign the money you have to specific jobs. phooey! budget lets you set limits for just the categories you want to watch.",
    price: "$109 a year or $14.99 a month. The direct web trial lasts 34 days.",
    details: [
      "Assign available money to categories each time you get paid.",
      "YNAB Together covers up to six people on one subscription.",
      "Direct import for supported banks in the US, Canada, UK and EU, plus file imports.",
    ],
    example: "You’ve just been paid. What comes first?",
    scenario:
      "If you want to divide the whole paycheck between rent, groceries and next month’s bills before spending any of it, YNAB’s method provides that routine. You can revisit those assignments when plans change.",
    fit: "If the number you check at the store is how much of a $450 grocery limit remains, start there in phooey! budget. Add a savings envelope for an annual bill when you’re ready. You can leave the rest of your paycheck unallocated.",
    move: [
      "Export your plan from YNAB on the web. Keep both files. The plan file describes your categories and budget amounts, while the register holds transactions.",
      "Start with one account’s transactions from Register.csv. In phooey! budget, open Transactions → Import, choose that account and preview the rows. Check one inflow and one outflow.",
      "Compare the account balance and recreate the limits or savings envelopes you want to keep. Importing the register won’t recreate your monthly plan.",
    ],
    sources: [
      ["Pricing and bank coverage", "https://www.ynab.com/pricing"],
      [
        "The YNAB method",
        "https://www.ynab.com/guide/foundations-the-ynab-method",
      ],
      [
        "Exporting plan data",
        "https://support.ynab.com/en_us/how-to-export-plan-data-Sy_CouWA9",
      ],
    ],
  },
  {
    slug: "wallet",
    name: "Wallet by BudgetBakers",
    reviewed: "2026-12-25",
    summary:
      "Wallet lets a group owner choose which accounts each person sees. In phooey! budget, everyone in a household sees its records, and the owner decides who can edit them.",
    price:
      "Free plan or Premium. Open Get Wallet Premium in the app for monthly, annual and lifetime prices.",
    details: [
      "Track personal spending and choose individual accounts to share with a group.",
      "A Premium owner sets access per account in the mobile app. Members can join for free.",
      "Bank connections and transaction exports are Premium features. The web app exports CSV or XLS.",
    ],
    example: "Who should see your checking account?",
    scenario:
      "If you want to share the rent account with a roommate while keeping other accounts private in the same app, Wallet’s group permissions are a good fit. Check each member’s access when they join. Wallet manages groups on mobile.",
    fit: "If you both want the same view of all household spending, the Viewer and Editor roles in phooey! budget keep that decision simple. Only add accounts that everyone in the household should see. Leaving an account out of a spending limit doesn’t hide it.",
    move: [
      "While you have Wallet Premium, export the records you want from the web app. Choose CSV and start with a single account and a short date range.",
      "In phooey! budget, choose Transactions → Import and select the destination account. Preview the Wallet CSV and check the currency, transaction dates and signs.",
      "Compare totals before adding older records. Recreate household access separately. Wallet’s per-account permissions won’t travel with the CSV.",
    ],
    sources: [
      [
        "Premium plans",
        "https://support.budgetbakers.com/hc/en-us/articles/7151349344018-Everything-about-Premium",
      ],
      [
        "Group permissions",
        "https://support.budgetbakers.com/hc/en-us/articles/7149394922002-Everything-about-Group-Sharing",
      ],
      [
        "Exporting records",
        "https://support.budgetbakers.com/hc/en-us/articles/7151606064018-How-to-export-transactions-from-Wallet",
      ],
    ],
  },
  {
    slug: "monarch",
    name: "Monarch Money",
    reviewed: "2026-12-25",
    summary:
      "Monarch combines household budgeting with investment tracking. phooey! budget is a lower-cost option if you mainly want to track spending, split bills and plan savings.",
    price:
      "Core costs $99.99 a year or $14.99 a month. Plus costs $199.99 a year.",
    details: [
      "Choose a category budget or group flexible expenses into one monthly allowance.",
      "Invite household members to collaborate on the same financial picture.",
      "Connect financial institutions and download transaction or balance history as CSV.",
    ],
    example: "One flexible amount or separate limits?",
    scenario:
      "Suppose you spend $60 less on restaurants and $60 more on groceries. Monarch’s Flex budget lets both draw on one flexible allowance. Monarch also offers category budgeting, and Plus adds deeper investment analysis and forecasting.",
    fit: "In phooey! budget, put a $500 limit on Food and a $150 limit on Dining out beneath it. A $40 dinner reduces both figures. You can see how much is left for meals out while keeping an eye on the bigger total.",
    move: [
      "Filter Monarch transactions to one account and one month, then download a transaction CSV. Save balance history separately if you need it.",
      "In phooey! budget, choose Transactions → Import and select the account. Map the date, merchant and amount columns and check a purchase and a deposit in the preview.",
      "Reconcile that month before bringing over the rest. Set up limits separately and keep your original files for investment history and other information outside the transaction register.",
    ],
    sources: [
      ["Core and Plus pricing", "https://www.monarch.com/pricing"],
      [
        "Flex budgeting",
        "https://help.monarch.com/hc/en-us/articles/32125337244052-Using-Flex-Budgeting",
      ],
      [
        "Household access",
        "https://help.monarch.com/hc/en-us/articles/20926382202004-Monarch-for-Couples-and-Households",
      ],
      [
        "Downloading history",
        "https://help.monarch.com/hc/en-us/articles/15526600975764-Downloading-Transaction-or-Account-History",
      ],
    ],
  },
];
