import type { Comparison } from "./catalog.ts";

// Shared U.S. list prices. Review the linked plan pages before updating the date.
const quickBooks = {
  slug: "quickbooks",
  name: "QuickBooks Online",
  reviewed: "2026-12-25",
  price:
    "Simple Start lists at $38 a month in the US. Higher tiers offer more users and features.",
  sources: [
    ["US plans and pricing", "https://quickbooks.intuit.com/pricing/"],
    [
      "Simple Start and payment terms",
      "https://quickbooks.intuit.com/online/simple-start/",
    ],
  ],
};
const wave = {
  slug: "wave",
  name: "Wave",
  reviewed: "2026-12-25",
  price: "Starter is free. Pro costs $19 a month or $190 a year in the US.",
  sources: [["Plans, features and fees", "https://www.waveapps.com/pricing"]],
};

export const financeComparisons: Comparison[] = [
  {
    slug: "tiller",
    name: "Tiller",
    reviewed: "2026-12-25",
    price: "$99 a year after a 30-day trial. Tiller includes bank feeds.",
    summary:
      "Tiller feeds bank activity into Google Sheets or Excel. phooey! finance gives you a business ledger with a spreadsheet view, receipt attachments and a quarterly tax planner.",
    details: [
      "Work in your own spreadsheet. Start from a template or build your own formulas and tabs.",
      "Tiller Money Feeds brings transactions and balances into linked spreadsheets.",
      "Share a workbook through Google Sheets or Excel with the permissions you choose.",
    ],
    example: "How much of your workbook would you keep?",
    scenario:
      "Say you use a custom formula to allocate overhead across five clients and a separate tab to forecast hiring. Tiller keeps that work next to the bank feed. If the formulas drive your decisions, keeping the workbook may save more time than switching.",
    fit: "If you mainly use the sheet to clean up descriptions and total expenses, try the spreadsheet view in phooey! finance. You can give a vendor a default category, attach a receipt to a row and open the profit report without maintaining formulas. Twelve months of the optional monthly SimpleFIN service bring the annual cost to $33 before tax.",
    move: [
      "Keep a copy of the workbook. Save one account’s transactions for a closed month as CSV, with a header row, dates, descriptions and signed amounts.",
      "Map the file in phooey! finance and preview the rows. Check category names, tags and any overlap with bank sync. Formulas, charts and custom tabs stay in your workbook.",
      "Compare the totals with your spreadsheet. Try editing several rows, then decide which reports you still want to run in Sheets or Excel.",
    ],
    sources: [
      ["Pricing and trial", "https://tiller.com/pricing/"],
      ["Money Feeds and sharing", "https://tiller.com/faqs/"],
      ["Foundation Template", "https://tiller.com/ft-demo/"],
    ],
  },
  {
    ...quickBooks,
    summary:
      "QuickBooks Online Simple Start gives one business user and two accountants access to the books. phooey! finance suits someone who maintains their own ledger and shares filtered exports.",
    details: [
      "Simple Start includes business reports, expense categorization and mobile receipt capture.",
      "Connect supported bank accounts to import activity and match receipts to expenses.",
      "Invite two accountants on Simple Start. QuickBooks Payments can add payment options to invoices, subject to approval and fees.",
    ],
    example: "What does your accountant need at month-end?",
    scenario:
      "If your accountant wants to open the same books, inspect the original entries and work alongside you, ask which QuickBooks reports and permissions they use. A monthly CSV may leave them with extra reconciliation work.",
    fit: "If you already review each expense yourself and send a categorized file, try that routine in phooey! finance. Filter the month, check the receipts and export your transactions. You can create PDF invoices in phooey! invoicer, which is included. You arrange delivery and payment separately.",
    move: [
      "List the reports, accountant permissions and payment services you rely on. Keep copies of your existing reports and supporting documents.",
      "Prepare a single-account CSV for one month from your records or bank. Preview it in phooey! finance. A CSV won’t recreate your chart of accounts, reconciliations or outstanding invoices.",
      "Compare income, expenses and transfers with the original records. Check that the export gives your accountant what they need before switching.",
    ],
  },
  {
    ...wave,
    summary:
      "Wave Starter includes free bookkeeping and invoicing. Wave Pro adds automatic bank imports and receipt capture. phooey! finance pairs a paid ledger with PDF invoicing and optional bank sync.",
    details: [
      "Starter includes bookkeeping records, bills, estimates and invoices. Pro adds receipt capture.",
      "Pro imports and categorizes transactions through supported bank connections.",
      "Eligible businesses can apply for payments through Wave invoices. Processing fees apply.",
    ],
    example: "Do you enter transactions by hand or sync them?",
    scenario:
      "If you enter a few transactions a week and send occasional invoices, Wave Starter may cover the whole routine for free. Wave Pro is worth comparing if you want automatic imports, receipt capture and late payment reminders together.",
    fit: "phooey! finance includes file imports, payee rules and receipt attachments for $15 a year. With twelve months of SimpleFIN at $1.50 a month, the total is $33 before tax. Check that your institution is supported and decide how you’ll collect invoice payments.",
    move: [
      "Choose a month with a sale, a refund and a transfer. Keep the original report, invoices and receipts for comparison.",
      "Import a CSV for one account. Check that the refund reduces the right expense and that a bank transfer doesn’t increase sales.",
      "Compare the same period in both ledgers. Separately check unpaid invoices and any active payment arrangements before changing systems.",
    ],
  },
];

export const invoicerComparisons: Comparison[] = [
  {
    slug: "square",
    name: "Square Invoices",
    reviewed: "2026-12-25",
    price:
      "Square Free has no monthly fee. Plus is $49 and Premium is $149 per month per location in the US. Payment processing costs extra.",
    summary:
      "Square can send a recurring invoice, request a deposit and collect the payment. phooey! invoicer creates a PDF for you to deliver and tracks what customers pay elsewhere.",
    details: [
      "Send invoices through Square, including recurring invoices on a schedule.",
      "Request deposits and take payments through Square. Processing fees depend on the plan and payment method.",
      "Schedule reminders around the due date. Plus also supports payment schedules.",
    ],
    example: "Who handles the deposit?",
    scenario:
      "For a $1,200 photography job with a $300 booking deposit, Square can request the deposit and set a later due date for the rest. If the customer expects to pay from the invoice, that can remove a round of emails.",
    fit: "If your customer already pays by bank transfer, include instructions on the PDF. After the $300 arrives, record it against the $1,200 invoice. The remaining balance is $900. You handle the follow-up yourself.",
    move: [
      "List recurring invoices, deposits and payment schedules that are still active in Square. Leave outstanding payment links in place while you test.",
      "Recreate one typical job as an unpaid draft. Add payment instructions, preview the PDF and check the due date.",
      "Pick a first new job for the change. Track the old job in its original system so the customer doesn’t receive two requests for the same work.",
    ],
    sources: [
      [
        "Plans, processing and invoice features",
        "https://squareup.com/us/en/invoices/pricing",
      ],
    ],
  },
  {
    slug: "zoho",
    name: "Zoho Invoice",
    reviewed: "2026-12-25",
    price:
      "Free invoicing software with usage limits. Check Settings → Usage Stats for your current invoice allowance.",
    summary:
      "Zoho Invoice includes time tracking, a customer portal and payment reminders for free. phooey! invoicer works well when you already track hours elsewhere and need a branded PDF and a record of payments.",
    details: [
      "Turn project hours into invoices and give customers access to a self-service portal.",
      "Collect payments online or record offline payments.",
      "Automate payment reminders and review reports in Zoho Invoice.",
    ],
    example: "Where do you track billable time?",
    scenario:
      "If a consultant logs time throughout the week and bills directly from those entries, Zoho keeps the time record and the invoice together. The portal can also help clients who need to retrieve previous bills.",
    fit: "If the approved hours arrive from another tool, put the quantity and rate on an invoice in phooey! invoicer and send the PDF through your existing channel. The annual plan also includes phooey! finance for tracking income and expenses.",
    move: [
      "Keep time records and a list of unbilled project hours. Check whether clients use the portal to access past invoices.",
      "Use a completed project as a test. Enter its hours, rates and discounts in a draft in phooey! invoicer and compare the total with the original.",
      "Decide how you will share future PDFs and follow up on late payments. Keep the test as a draft to avoid issuing the same bill twice.",
    ],
    sources: [
      [
        "Free plan features",
        "https://www.zoho.com/us/invoice/kb/general/zoho-invoice-free.html",
      ],
      [
        "Invoice usage limits",
        "https://www.zoho.com/us/invoice/kb/general/invoices-creation-free.html",
      ],
    ],
  },
  {
    ...quickBooks,
    summary:
      "QuickBooks Online Simple Start connects estimates, invoicing and bookkeeping. phooey! invoicer is a fit for clients who ask you to upload a finished PDF to their own purchasing system.",
    details: [
      "Convert estimates to invoices and send them to customers from QuickBooks.",
      "Eligible businesses can accept cards and bank transfers with a separate QuickBooks Payments account. Fees apply.",
      "Track invoice status and reminders alongside your QuickBooks accounting records.",
    ],
    example: "Does the customer need an online payment button?",
    scenario:
      "If an approved estimate should turn into an emailed invoice with a way to pay immediately, QuickBooks brings those steps together. Factor in payment approval and processing costs as well as the Simple Start subscription.",
    fit: "A procurement team might require a purchase order number, a PDF and payment through its own system. In phooey! invoicer, include the reference, check the PDF, then upload it yourself. Record the payment when it arrives and check the deposit separately in phooey! finance.",
    move: [
      "Keep existing estimates, payment links and open invoices in QuickBooks while you test a new draft.",
      "Enter one representative job in phooey! invoicer. Check the purchase order reference, customer address and amount due against the client’s requirements.",
      "Choose the next unused invoice number and agree on how future deposits will reach your books. An issued invoice doesn’t collect money.",
    ],
    sources: [
      ...quickBooks.sources,
      [
        "Sending an invoice",
        "https://quickbooks.intuit.com/learn-support/en-us/help-article/invoicing/use-gmail-address-send-invoices/L7bMJtO01_US_en_US",
      ],
    ],
  },
  {
    ...wave,
    summary:
      "Wave Starter offers free invoices and PDF exports. Wave Pro automates late payment reminders. phooey! invoicer includes reusable layouts and manual payment tracking with your phooey! finance subscription.",
    details: [
      "Create unlimited invoices and estimates. Download a PDF or share an invoice link.",
      "Apply for online card and bank payments through Wave. Processing fees apply.",
      "Pro includes automated late payment reminders and reusable message templates.",
    ],
    example: "How do you chase a late invoice?",
    scenario:
      "Wave Starter is a useful choice if you want free invoices and PDF downloads. If you spend time every week sending reminders, compare Wave Pro’s automated follow-up with the time you spend doing it manually.",
    fit: "For a few long-term clients, you may prefer to check the outstanding amount and write a personal note. Filter for overdue invoices in phooey! invoicer, confirm the last payment and send the PDF with your message.",
    move: [
      "Keep a PDF of a typical Wave invoice and a list of open balances. Note any scheduled reminders or active payment links.",
      "Create a branding preset and recreate the example as a draft. Compare the line totals, due date and payment instructions.",
      "Use one system for each outstanding bill. Send new work through your chosen process and keep old invoices accessible for follow-up.",
    ],
    sources: [
      ...wave.sources,
      [
        "Sharing a PDF or link",
        "https://support.waveapps.com/hc/en-us/articles/21046591429396-Send-an-invoice-outside-of-Wave",
      ],
    ],
  },
];
