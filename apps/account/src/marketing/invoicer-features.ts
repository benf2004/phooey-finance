import type { Feature } from "./catalog.ts";

export const invoicerFeatures: Feature[] = [
  {
    slug: "create-invoice",
    name: "Create an invoice",
    title: "Turn finished work into an invoice",
    summary:
      "Start with the customer, add the work you delivered and check what’s due. Keep a draft while you’re editing and issue it when the billing details are final.",
    image: "invoice-editor",
    alt: "Invoice editor with customer details, terms and line items",
    steps: [
      [
        "Set the billing details",
        "Choose New invoice. Check your business under From and select a saved customer or enter the recipient under Bill To. Set the date, currency and payment terms. Check that the due date matches your agreement.",
      ],
      [
        "Describe the work",
        "For a design project, enter six hours at $80 and a separate $40 printing charge. The subtotal should be $520. Use a description the customer can match to the work, such as Website illustrations, first round.",
      ],
      [
        "Check the final amount",
        "A 10% discount on $520 brings the subtotal to $468. Invoicer calculates percentage tax on the discounted amount and adds shipping afterward. Review the total and include payment instructions.",
      ],
      [
        "Issue when ready",
        "Choose Save draft while waiting for approval. Preview the PDF and confirm the customer, dates and balance. Issue invoice locks the billing details and assigns a number if you’re using automatic numbering.",
      ],
    ],
    questions: [
      [
        "Does issuing send an email?",
        "No. Download the PDF and deliver it through your own email or the client’s billing portal.",
      ],
      [
        "Can I reuse last month’s invoice?",
        "Open it and choose Duplicate as draft. Check the dates, rates and recipient before issuing the new copy.",
      ],
    ],
    help: "create-invoice/",
    related: "pdf-invoices",
  },
  {
    slug: "pdf-invoices",
    name: "PDF invoices",
    title: "Preview the PDF your client will see",
    summary:
      "Check page breaks, billing details and payment instructions before you send the file. Download a copy for your records and another for the client’s billing system.",
    image: "invoice-editor",
    alt: "Invoice editor showing the document beside its billing controls",
    steps: [
      [
        "Preview while the invoice is editable",
        "Open a saved draft and choose Preview PDF. Read it from the customer’s perspective. Can they identify the project, find the due date and tell where to send payment?",
      ],
      [
        "Look at the last page",
        "For a longer project, check that the final line item, totals and notes are easy to follow across pages. If the client needs A4 instead of US Letter, change the paper size while it’s still a draft.",
      ],
      [
        "Download the issued version",
        "Once the details are final, issue the invoice, then choose Download PDF. Check the assigned number on the file you’re about to send. Attach it to an email or upload it to the customer’s portal.",
      ],
    ],
    questions: [
      [
        "Why does my PDF say it’s a sample?",
        "The public demo marks its PDFs as samples. Sign in to your own workspace to create the invoice you’ll send to a customer.",
      ],
      [
        "Can I preview an invoice after issuing it?",
        "Yes. Open the issued invoice and preview or download it again. Issuing locks the billing details.",
      ],
    ],
    help: "preview-download/",
    related: "track-payments",
  },
  {
    slug: "track-payments",
    name: "Track payments",
    title: "Keep track of unpaid invoices",
    summary:
      "See which invoices are overdue and how much each client still owes. Record deposits and partial payments after the money reaches you.",
    image: "invoicer-invoices",
    alt: "Invoice list with due dates, payment status and outstanding balances",
    steps: [
      [
        "Start with the issued invoice",
        "Find the invoice by customer or number. Check the payment against your bank or payment provider, then open the invoice and choose Record payment.",
      ],
      [
        "Enter the total received so far",
        "On a $900 invoice, a $300 deposit leaves $600 due. If the client later pays another $200, enter $500 under Amount paid and choose Save payment. The remaining balance is now $400.",
      ],
      [
        "Follow up on what’s left",
        "Filter the list for overdue invoices and check the outstanding amount before contacting a client. When the last $400 arrives, update Amount paid to $900. The invoice will show as paid.",
      ],
    ],
    questions: [
      [
        "Does Invoicer charge the customer?",
        "No. Collect the payment through your bank or payment provider. Recording it in Invoicer updates the balance on the invoice.",
      ],
      [
        "When is an invoice overdue?",
        "An issued invoice with an unpaid balance becomes overdue once its due date has passed in UTC. A draft never becomes overdue.",
      ],
      [
        "Should I add the latest payment to the old total?",
        "Yes. The field holds the combined amount received for that invoice. Invoicer rejects totals above the invoice amount.",
      ],
    ],
    help: "create-invoice/",
    related: "duplicate-invoices",
  },
  {
    slug: "branding",
    name: "Branding presets",
    title: "Save a look for your invoices",
    summary:
      "Keep your logo, colors, type and paper size together in a preset. Use a default for everyday work and a second layout when a client has different requirements.",
    image: "invoicer-branding",
    alt: "Branding presets with typography, colors and paper sizes",
    steps: [
      [
        "Create a preset",
        "Open Branding and choose New preset. Give it a recognizable name, such as Studio · Letter. Add a PNG or JPEG logo and choose the colors, type and labels you want on your invoices.",
      ],
      [
        "Choose a paper size",
        "Pick US Letter or A4. Try the layout on a draft with a long billing address and several line items. Use the PDF preview to check how the logo and totals appear on the page.",
      ],
      [
        "Use it again",
        "Choose Save preset and set your usual layout as the default. For a client who requires A4, save a separate preset and choose it when creating their invoice.",
      ],
    ],
    questions: [
      [
        "Will a new logo change earlier invoices?",
        "No. Saved invoices retain their own branding. Changing or deleting a preset leaves those documents intact.",
      ],
      [
        "Can I use separate brands for separate businesses?",
        "Yes. Switch to the right business before creating the preset. Each business has its own branding, customers and invoice numbering.",
      ],
    ],
    help: "preview-download/",
    related: "customers",
  },
  {
    slug: "customers",
    name: "Saved customers",
    title: "Reuse a client’s billing details",
    summary:
      "Save the billing address and email once, then choose the customer on a new invoice. Earlier invoices keep the details they were issued with.",
    image: "invoicer-customers",
    alt: "Customer directory showing billing names, addresses and email addresses",
    steps: [
      [
        "Save the billing contact",
        "Open Customers and choose Add customer. Enter the name and address that should appear on the invoice. If the client has a separate accounts payable inbox, save that email with the record.",
      ],
      [
        "Start the next invoice",
        "In Bill To, choose the saved customer. Check the filled address against the purchase order. Add project-specific information, such as a new reference number, to this invoice.",
      ],
      [
        "Handle an address change",
        "Edit the customer record for future invoices. Open any outstanding drafts and check the address there too. A saved invoice keeps its own copy of the billing details.",
      ],
    ],
    questions: [
      [
        "Does saving an email send anything?",
        "No. The address is part of the customer record. You decide when and how to send the finished PDF.",
      ],
      [
        "Why can’t I see a customer from another business?",
        "Each business has its own customer list. Check the business selected in the sidebar before adding a duplicate.",
      ],
    ],
    help: "create-invoice/",
    related: "create-invoice",
  },
  {
    slug: "duplicate-invoices",
    name: "Duplicate invoices",
    title: "Start next month’s bill from the last one",
    summary:
      "Copy a saved invoice into a new, unpaid draft. Keep the familiar line items, update what changed and review the new bill before issuing it.",
    image: "invoicer-invoices",
    alt: "Invoice list with customers, invoice numbers and amounts due",
    steps: [
      [
        "Choose a saved invoice",
        "Open the last bill for the same customer and project. Duplicate as draft uses the last saved version, so save any draft changes you want to carry over first.",
      ],
      [
        "Update the work and dates",
        "For a monthly retainer, keep the regular service line, replace last month’s date range and remove one-off charges. Check the due date, contact details and rates against the current agreement.",
      ],
      [
        "Review the new document",
        "The duplicate starts unpaid and without an assigned number. Check the PDF, issue the new invoice and send it yourself. The earlier invoice keeps its number and payment history.",
      ],
    ],
    questions: [
      [
        "Will this send invoices automatically?",
        "No. You start each copy yourself, which gives you a chance to review changing amounts and dates.",
      ],
      [
        "What happens to a deposit on the old invoice?",
        "It stays with the original. Only record payments received for the new invoice against its balance.",
      ],
    ],
    help: "create-invoice/",
    related: "branding",
  },
];
