import { features } from "./features.ts";
import { comparisons } from "./comparisons.ts";
import { financeFeatures } from "./finance-features.ts";
import { invoicerFeatures } from "./invoicer-features.ts";
import {
  financeComparisons,
  invoicerComparisons,
} from "./business-comparisons.ts";

export type Product = "budget" | "finance" | "invoicer";
export type ProductLinks = {
  finance: string;
  budget?: string;
  invoicer?: string;
  portal?: string;
  source?: string;
};

type Entry = { slug: string; name: string; summary: string };
export type StepCopy =
  string | (string | { label: string; href: `https://${string}` })[];
export type Feature = Entry & {
  title: string;
  demo?: string;
  image: string;
  alt: string;
  steps: [string, StepCopy][];
  questions: [string, string][];
  help: string;
  related: string;
};
export type Comparison = Entry & {
  reviewed: string;
  price: string;
  details: [string, string, string];
  example: string;
  scenario: string;
  fit: string;
  move: string[];
  sources: string[][];
};

type Catalog = {
  name: string;
  styles: string;
  features: Feature[];
  comparisons: Comparison[];
  guideIntro: string;
  compareIntro: string;
  price: string;
  // Each pair defines the row heading and Phooey's side of the comparison.
  rows: [[string, string], [string, string], [string, string]];
  trial: string;
  firstGuide: string;
  firstGuideLabel: string;
};

export const catalogs: Record<Product, Catalog> = {
  budget: {
    name: "Budget",
    styles: "budget/style.css",
    features,
    comparisons,
    guideIntro:
      "Start with a bank statement, plan a month of spending or work out your share of a bill. Pick a guide to see how it works in Budget.",
    compareIntro:
      "Compare prices, budgeting methods and household access. Each comparison explains what you can bring over from your current app.",
    price:
      "$10 a year after a 30-day trial. SimpleFIN is optional and billed separately at $1.50 a month.",
    rows: [
      [
        "Planning",
        "Set category limits, schedule bills and save in envelopes.",
      ],
      [
        "Sharing",
        "Give household members view or edit access to shared records.",
      ],
      [
        "Transactions",
        "Enter by hand, import files or connect selected accounts through SimpleFIN.",
      ],
    ],
    trial: "Try one month of your transactions",
    firstGuide: "import-transactions",
    firstGuideLabel: "How transaction imports work",
  },
  finance: {
    name: "Finance",
    styles: "assets/finance-promo.css",
    features: financeFeatures,
    comparisons: financeComparisons,
    guideIntro:
      "Bring in business transactions, match transfers and organize receipts. Follow the work from your bank statement to your quarterly estimate.",
    compareIntro:
      "Compare spreadsheet workflows, bank feeds and bookkeeping tools. See what to test with one month of records before you move your ledger.",
    price:
      "$15 a year for Finance and Invoicer after a 30-day trial. SimpleFIN bills separately at $1.50 a month for optional bank sync.",
    rows: [
      [
        "Bookkeeping",
        "Review entries in a list or spreadsheet, attach receipts and track profit by period.",
      ],
      [
        "Bank activity",
        "Enter records manually, import CSV files or sync selected accounts through SimpleFIN.",
      ],
      [
        "Working together",
        "Export filtered transactions for your accountant and create client PDFs with Invoicer.",
      ],
    ],
    trial: "Check one month before switching",
    firstGuide: "import-transactions",
    firstGuideLabel: "How to import a CSV",
  },
  invoicer: {
    name: "Invoicer",
    styles: "invoicer/style.css",
    features: invoicerFeatures,
    comparisons: invoicerComparisons,
    guideIntro:
      "Build an invoice from your client’s billing details, check the PDF and keep the balance up to date as payments come in.",
    compareIntro:
      "Compare how each app delivers invoices, handles payments and follows up on overdue bills. Try a typical client job before switching.",
    price: "Included with Phooey Finance for $15 a year after a 30-day trial.",
    rows: [
      [
        "Invoicing",
        "Use saved customers and branding presets. Download a PDF and send it yourself.",
      ],
      [
        "Payments",
        "Collect money separately and record the total received, including partial payments.",
      ],
      [
        "Follow-up",
        "Filter overdue invoices and contact the client through your own email or billing system.",
      ],
    ],
    trial: "Test your billing process",
    firstGuide: "create-invoice",
    firstGuideLabel: "How to create an invoice",
  },
};

export function productActions(
  product: Product,
  links: ProductLinks,
  demo?: string,
) {
  if (product === "budget") {
    const login = links.budget + "/auth/login";
    return {
      login,
      signup: login + "?signup=1",
      demo: links.budget + "/#demo/" + (demo ?? "budget"),
    };
  }
  const portal = links.portal ?? "";
  return {
    login:
      product === "finance"
        ? portal + "/dashboard"
        : (links.invoicer || "https://invoicer.phooey.foo") + "/auth/login",
    signup: portal + "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dfinance",
    demo:
      product === "finance"
        ? "/dashboard-preview" + (demo ? "?view=" + demo : "")
        : "/demo/",
  };
}
