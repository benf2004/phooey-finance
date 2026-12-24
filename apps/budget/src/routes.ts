// Budget accepts only these exact hash names after sign-in. Keep the original
// name in the return link so the settings and organization tabs can read it.
const pages = [
  "budget",
  "plan",
  "accounts",
  "organize",
  "tags",
  "rules",
  "payees",
  "wealth",
  "transactions",
  "scheduled",
  "reports",
  "settings",
  "household",
] as const;

const aliases = {
  categories: "organize",
  "organize/categories": "organize",
  "organize/payees": "payees",
  "organize/tags": "tags",
  "organize/rules": "rules",
  connections: "settings",
  notifications: "settings",
  data: "settings",
  periods: "settings",
} as const;

export function budgetPage(name: string) {
  if (Object.hasOwn(aliases, name))
    return aliases[name as keyof typeof aliases];
  return pages.find((page) => page === name);
}
