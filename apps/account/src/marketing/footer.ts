import { escape } from "../html.ts";
import {
  catalogs,
  productActions,
  type Product,
  type ProductLinks,
} from "./catalog.ts";

type Link = [string, string];

const descriptions = {
  budget: "Plan your spending and share a household budget.",
  finance: "Track business income, expenses and profit.",
  invoicer: "Create invoices and keep track of payments.",
};

export function productFooter(product: Product, links: ProductLinks) {
  const docs = "https://docs.phooey.foo/" + product + "/";
  const source = links.source || "https://github.com/benf2004/phooey-finance";
  const finance = product === "finance" ? "" : links.finance;
  const { features, comparisons } = catalogs[product];
  const { demo, login } = productActions(product, links);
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
        <a href="/" aria-label="${catalogs[product].name}">${product}</a>
      </div>
      <p>${descriptions[product]}</p>
      <a class="license" href="${escape(source)}">Open source · AGPL-3.0</a>
    </div>
    <nav aria-label="Footer">
      ${group("Features", [
        ...features.map(({ name, slug }): Link => [
          name,
          "/features/" + slug + "/",
        ]),
        ["All features", "/features/"],
      ])}
      ${group("Product", [
        ["Pricing", "/pricing/"],
        ["Live demo", demo],
        ["FAQ", "/#faq"],
        ["Sign in", login],
      ])}
      ${group("Compare", [
        ...comparisons.map(({ name, slug }): Link => [
          name,
          "/compare/" + slug + "/",
        ]),
        ["All comparisons", "/compare/"],
      ])}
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
