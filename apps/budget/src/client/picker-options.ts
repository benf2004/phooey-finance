import type { Category, Payee, Transaction } from "../model";
import { parentAt, pathAt } from "../planning";

function fold(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export type PickOption = {
  value: string;
  label: string;
  path?: string;
  detail?: string;
  subtitle?: string;
  keywords?: string;
  depth?: number;
};

export function matchingOptions<T extends PickOption>(
  options: T[],
  query: string,
) {
  const words = fold(query).split(/\s+/);
  if (!words[0]) return options;
  return options.filter((o) => {
    const text = fold(
      [o.path || o.label, o.detail, o.subtitle, o.keywords].join(" "),
    );
    return words.every((word) => text.includes(word));
  });
}

// A restricted picker can omit ancestors. Keep the full path for search,
// display and accessibility without making excluded parents selectable.
export function categoryOptions(
  catalog: Category[],
  allowed: Category[],
  day?: string,
) {
  const ids = new Set(allowed.map((c) => c.id));
  const positions = new Map(catalog.map((c, i) => [c.id, c.position ?? i]));
  const siblings = new Map<string, Category[]>();
  for (const c of allowed) {
    const parent = parentAt(c, day);
    const key = parent && ids.has(parent) ? parent : "";
    if (!siblings.has(key)) siblings.set(key, []);
    siblings.get(key)!.push(c);
  }
  const result: (PickOption & { category: Category })[] = [];
  function visit(parent: string, depth: number) {
    const group = siblings.get(parent) ?? [];
    group.sort(
      (a, b) => (positions.get(a.id) ?? 0) - (positions.get(b.id) ?? 0),
    );
    for (const category of group) {
      result.push({
        category,
        value: category.id,
        label: category.name,
        path: pathAt(catalog, category.id, day),
        depth,
      });
      visit(category.id, depth + 1);
    }
  }
  visit("", 0);
  return result;
}

const key = (s: string) => s.trim().toLowerCase();
export function payeeNames(payees: Payee[]) {
  return new Set(payees.flatMap((p) => [p.name, ...p.aliases]).map(key));
}

export function payeeOptions(
  payees: Payee[],
  history: Pick<Transaction, "type" | "payee">[],
) {
  const seen = payeeNames(payees);
  const options: (PickOption & { payee?: Payee })[] = payees.map((p) => ({
    value: p.name,
    label: p.name,
    keywords: p.aliases.join(" "),
    payee: p,
  }));
  for (const t of history) {
    const name = t.payee.trim();
    if (t.type === "transfer" || !name || seen.has(key(name))) continue;
    seen.add(key(name));
    options.push({ value: name, label: name });
  }
  return options;
}
