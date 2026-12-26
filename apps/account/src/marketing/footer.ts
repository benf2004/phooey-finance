import { escape } from "../html.ts";
import { comparisons } from "./comparisons.ts";
import { features } from "./features.ts";

type Product = "budget" | "finance" | "invoicer";
type Link = [string, string];

const descriptions = {
  budget: "Plan your spending and share a household budget.",
  finance: "Track business income, expenses and profit.",
  invoicer: "Create invoices and keep track of payments.",
};

export function productFooter(
  product: Product,
  links: {
    finance: string;
    budget?: string;
    budgetPromo?: string;
    invoicer?: string;
    source?: string;
  },
) {
  const docs = "https://docs.phooey.foo/" + product + "/";
  const source = links.source || "https://github.com/benf2004/phooey-finance";
  const finance = product === "finance" ? "" : links.finance;
  const promo = product === "budget" ? "" : links.budgetPromo;
  const topics: Record<Product, Link[]> = {
    budget: [
      ...features.map(({ name, slug }): Link => [
        name,
        "/features/" + slug + "/",
      ]),
      ["All features", "/features/"],
    ],
    finance: [
      ["Import transactions", docs + "import-csv/"],
      ["Bank sync", docs + "bank-sync/"],
      ["Transfers", docs + "link-transactions/"],
      ["Quarterly estimates", "/#auto-title"],
      ["Transaction tools", "/#more-title"],
      ["All features", "/#features"],
    ],
    invoicer: [
      ["Create an invoice", docs + "create-invoice/"],
      ["PDF downloads", docs + "preview-download/"],
      ["Track payments", "/#planning-title"],
      ["Branding presets", "/#more-title"],
      ["All features", "/#features"],
    ],
  };
  const demo = {
    budget: (links.budget ?? "") + "/#demo/budget",
    finance: "/dashboard-preview",
    invoicer: "/demo/",
  };
  const login = {
    budget: (links.budget ?? "") + "/auth/login",
    finance: "/dashboard",
    invoicer: (links.invoicer || "https://invoicer.phooey.foo") + "/auth/login",
  };
  function group(title: string, items: Link[]) {
    return `<div><h2>${title}</h2><ul>${items
      .map(
        ([label, url]) =>
          `<li><a href="${escape(url)}">${escape(label)}</a></li>`,
      )
      .join("")}</ul></div>`;
  }
  return `<footer id="footer" class="directory">
    <div class="directory-brand">
      <div class="signature">
        <a href="https://phooey.foo/" aria-label="Phooey home"><img src="/business/assets/phooey.svg" alt="phooey!" width="90" height="31"></a>
        <a href="/">${product}</a>
      </div>
      <p>${descriptions[product]}</p>
      <a class="license" href="${escape(source)}">Open source · AGPL-3.0</a>
    </div>
    <nav aria-label="Footer">
      ${group("Features", topics[product])}
      ${group("Product", [
        ["Pricing", "/pricing/"],
        ["Live demo", demo[product]],
        ["FAQ", "/#faq"],
        ["Sign in", login[product]],
      ])}
      ${
        promo === undefined
          ? ""
          : group(product === "budget" ? "Compare" : "Compare Budget", [
              ...comparisons.map(({ name, slug }): Link => [
                name,
                promo + "/compare/" + slug + "/",
              ]),
              ["All comparisons", promo + "/compare/"],
            ])
      }
      ${group("Resources", [
        ["Help center", "https://docs.phooey.foo/"],
        ["Setup guide", docs],
        ["MCP server", docs + "mcp/"],
        ["GitHub", source],
        ["Support", finance + "/cloud/contact"],
      ])}
      ${group("Legal", [
        ["Privacy policy", finance + "/business/privacy/"],
        ["Terms of service", finance + "/business/terms/"],
      ])}
    </nav>
  </footer>`;
}
