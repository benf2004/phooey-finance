import names from "./names.json";
import search from "./search.json";

const glyphs = new Map(
  names.map((name, index) => [
    name + "-20-filled",
    String.fromCodePoint(0xe000 + index),
  ]),
);

export function fluentGlyph(id: string) {
  return glyphs.get(id);
}

export function iconLabel(id: string) {
  if (!id) return "Automatic";
  return id
    .replace(/-20-filled$/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("-", " ")
    .replace(/^./, (c) => c.toUpperCase());
}

const keywords: Record<string, string> = search.keywords;

export function iconCatalog(product: "budget" | "finance", existing: string[]) {
  const ids = new Set([...search[product], ...existing, ...glyphs.keys()]);
  return Array.from(ids, (id) => {
    const label = iconLabel(id);
    const key = label.toLowerCase().replaceAll(" ", "-");
    return {
      id,
      label,
      keywords: [id, label, keywords[key]].join(" ").toLowerCase(),
    };
  });
}

export function matchingIcons(
  icons: ReturnType<typeof iconCatalog>,
  query: string,
) {
  const terms = query
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(Boolean);
  if (!terms.length) return icons;
  const phrase = terms.join(" ");
  const matches = icons.filter((icon) =>
    terms.every((term) => icon.keywords.includes(term)),
  );
  // Keep the curated order within each group, but put "car" before "cart".
  return matches.sort(
    (a, b) =>
      Number(b.label.toLowerCase() === phrase) -
      Number(a.label.toLowerCase() === phrase),
  );
}
