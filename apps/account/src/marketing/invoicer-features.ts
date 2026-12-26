import type { Feature } from "./catalog.ts";

export const invoicerFeatures: Feature[] = [
  {
    slug: "create-invoice",
    name: "Create an invoice",
    title: "Create your first invoice",
    summary:
      "Enter who you’re billing, what you did and when you’d like to get paid.",
    image: "invoice-editor",
    alt: "Customer, payment terms and line items",
    steps: [
      [
        "Fill in the basics",
        "Click New invoice. Check From and choose a customer under Bill To. Set the date, currency and payment terms.",
      ],
      [
        "Add your work",
        "Say you spent six hours on illustrations at $80 an hour and paid $40 for printing. That’s $520.",
      ],
      [
        "Check the total",
        "A 10% discount brings it to $468. Percentage tax applies after the discount. Shipping comes last. Add payment instructions.",
      ],
      [
        "Issue the invoice",
        "Click Save draft if you’re still editing. Preview the PDF first. Issue invoice locks the details and adds a number if you use automatic numbering.",
      ],
    ],
    questions: [
      [
        "Does that email my client?",
        "No. Download the PDF and email it or upload it to their billing portal.",
      ],
      [
        "Can I reuse last month’s invoice?",
        "Yes. Open it and click Duplicate as draft.",
      ],
    ],
    help: "create-invoice/",
    related: "pdf-invoices",
  },
  {
    slug: "pdf-invoices",
    name: "PDF invoices",
    title: "Download an invoice as a PDF",
    summary: "See exactly what your client will get before you send it.",
    image: "invoice-editor",
    alt: "An invoice and its PDF preview",
    steps: [
      [
        "Preview the draft",
        "Click Preview PDF. Can your client tell what you did, when payment is due and how to pay?",
      ],
      [
        "Check the last page",
        "Make sure the totals and notes are easy to find. Need A4 instead of US Letter? Change it while it’s a draft.",
      ],
      [
        "Send the PDF",
        "Issue the invoice and click Download PDF. Check the invoice number, then email the file or upload it to your client’s portal.",
      ],
    ],
    questions: [
      [
        "Why does my PDF say sample?",
        "You’re in the demo. Sign in to phooey! invoicer to make your own invoice.",
      ],
      [
        "Can I download it again?",
        "Yes. Open the issued invoice to preview or download it. The billing details are locked.",
      ],
    ],
    help: "preview-download/",
    related: "track-payments",
  },
  {
    slug: "track-payments",
    name: "Track payments",
    title: "Who still owes you money?",
    summary:
      "See what’s overdue and how much is left after a deposit or partial payment.",
    image: "invoicer-invoices",
    alt: "Due dates, payments and balances",
    steps: [
      [
        "Find the invoice",
        "Once you’ve received the payment, look up the customer or invoice number and click Record payment.",
      ],
      [
        "Enter the total so far",
        "Say your client paid $300 up front and just sent another $200. Enter $500 in Amount paid and click Save payment.",
      ],
      [
        "Check the balance",
        "On a $900 invoice, that leaves $400. Once you get the rest, change Amount paid to $900.",
      ],
    ],
    questions: [
      [
        "Does phooey! invoicer charge my customer?",
        "No. You collect the money. Recording a payment updates the balance.",
      ],
      [
        "When is an invoice overdue?",
        "When an issued invoice still has a balance after its due date in UTC. Filter by Overdue to see which ones need a follow-up.",
      ],
      [
        "Can I enter more than the invoice total?",
        "No. Amount paid can’t exceed the invoice total.",
      ],
    ],
    help: "create-invoice/",
    related: "duplicate-invoices",
  },
  {
    slug: "branding",
    name: "Branding presets",
    title: "Add your logo to invoices",
    summary:
      "Save your logo, colors and fonts once. Use them on your next invoice.",
    image: "invoicer-branding",
    alt: "Saved colors, fonts and paper sizes",
    steps: [
      [
        "Create a preset",
        "Go to Branding → New preset. Give it a name, add a PNG or JPEG logo and pick your colors, fonts and labels.",
      ],
      [
        "Try it on a draft",
        "Pick US Letter or A4. Preview a PDF with a long address and a few line items to see how it fits.",
      ],
      [
        "Save it",
        "Click Save preset. Make your usual layout the default. Need A4 for one client? Save a second preset for them.",
      ],
    ],
    questions: [
      [
        "Will a new logo change old invoices?",
        "No. Saved invoices keep their branding even if you delete the preset.",
      ],
      [
        "Can I use a different logo for each business?",
        "Yes. Switch businesses before you create the preset. Each has its own branding, customers and invoice numbers.",
      ],
    ],
    help: "preview-download/",
    related: "customers",
  },
  {
    slug: "customers",
    name: "Saved customers",
    title: "Save a customer’s billing details",
    summary:
      "Invoice the same client every month? You only need to type their address once.",
    image: "invoicer-customers",
    alt: "Customer names, billing addresses and emails",
    steps: [
      [
        "Add a customer",
        "Go to Customers → Add customer. Enter their billing name and address. If invoices go to accounts payable, use that email.",
      ],
      [
        "Use the saved address",
        "Choose the customer under Bill To. Add anything specific to this invoice, like a purchase order number.",
      ],
      [
        "Update an address",
        "Edit the customer for future invoices. Check your drafts too. Saved invoices keep the address you used when you made them.",
      ],
    ],
    questions: [
      [
        "Will my customer get an email?",
        "No. You decide when to send the PDF.",
      ],
      [
        "Where did my customer go?",
        "Check the business selected in the sidebar. Each business has its own customer list.",
      ],
    ],
    help: "create-invoice/",
    related: "create-invoice",
  },
  {
    slug: "duplicate-invoices",
    name: "Duplicate invoices",
    title: "Reuse last month’s invoice",
    summary:
      "Make a copy and change the dates, hours or rates. The original stays as it was.",
    image: "invoicer-invoices",
    alt: "Invoices by customer, number and amount due",
    steps: [
      [
        "Make a copy",
        "Open last month’s invoice and click Duplicate as draft. If you’re copying a draft, save your changes first.",
      ],
      [
        "Update the details",
        "Change the billing period and remove any one-time charges. Check the rates, address and due date.",
      ],
      [
        "Send the new invoice",
        "The copy starts unpaid with no invoice number. Preview the PDF, issue the invoice and send it to your client.",
      ],
    ],
    questions: [
      [
        "Can I send these automatically?",
        "No. You make and send each copy yourself.",
      ],
      [
        "What happens to last month’s deposit?",
        "It stays with the original invoice. Only record new payments on the copy.",
      ],
    ],
    help: "create-invoice/",
    related: "branding",
  },
];
