import type { Data } from "./model";
export function initial(today = new Date().toISOString().slice(0, 10)): Data {
  return {
    revision: 0,
    settings: {
      name: "My household",
      currency: "USD",
      timeZone: "UTC",
      schedule: {
        anchor: today.slice(0, 7) + "-01",
        interval: 1,
        unit: "month",
      },
    },
    accounts: [],
    categories: [],
    transactions: [],
    observations: [],
    targets: [],
    overrides: [],
    bills: [],
    rules: [],
  };
}

// Offered once on an empty household. Loading older data must never seed
// new records over the household’s categories or alter existing targets.
export function starterCategories(): Data["categories"] {
  const food = crypto.randomUUID();
  return [
    {
      id: crypto.randomUUID(),
      name: "Housing",
      icon: "house",
      color: "#2056d9",
    },
    { id: food, name: "Food", icon: "utensils", color: "#127258" },
    {
      id: crypto.randomUUID(),
      name: "Groceries",
      icon: "cart",
      parentId: food,
    },
    {
      id: crypto.randomUUID(),
      name: "Dining out",
      icon: "coffee",
      parentId: food,
    },
    {
      id: crypto.randomUUID(),
      name: "Transport",
      icon: "car",
      color: "#6245a1",
    },
    {
      id: crypto.randomUUID(),
      name: "Utilities",
      icon: "zap",
      color: "#975306",
    },
    {
      id: crypto.randomUUID(),
      name: "Health",
      icon: "heart",
      color: "#ae3154",
    },
    {
      id: crypto.randomUUID(),
      name: "Personal",
      icon: "shirt",
      color: "#006d83",
    },
    {
      id: crypto.randomUUID(),
      name: "Entertainment",
      icon: "film",
      color: "#865305",
    },
    {
      id: crypto.randomUUID(),
      name: "Travel",
      icon: "plane",
      color: "#235cbf",
    },
  ];
}
