import { migrateBudgets } from "./named";
import { initial } from "./initial";
import { addDays, dateInZone, occurrenceDate } from "./engine-calendar";
import type { Data } from "./model";

// Synthetic household. Edits are confined to the current tab.
export function demo(): Data {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = dateInZone(timeZone);
  const data = initial(today),
    schedule = data.settings.schedule;
  const period = schedule.anchor;
  const first = occurrenceDate(schedule, -6);
  schedule.anchor = first;
  data.settings.name = "Parker household";
  data.settings.timeZone = timeZone;
  data.accounts = [
    {
      id: "checking",
      name: "Everyday checking",
      kind: "cash",
      date: addDays(first, -1),
      currency: "USD",
      balance: 320000,
    },
    {
      id: "savings",
      name: "Savings",
      kind: "asset",
      date: addDays(first, -1),
      currency: "USD",
      balance: 780000,
    },
  ];
  const categories = [
    ["Housing", 154000, 0, "Oak Street Rentals", 154000],
    ["Groceries", 60000, 7800, "Farmers Market", 40885],
    ["Transport", 27500, 1500, "Park & Ride", 14439],
    ["Utilities", 28000, 0, "City Water", 21540],
    ["Dining out", 25000, 0, "Juniper Café", 19450],
    ["Health", 15000, 3400, "Pharmacy", 5600],
    ["Entertainment", 12000, 0, "Cinema", 4675],
    ["Clothing", 22000, 0, "Maple Apparel", 11500],
    ["Travel", 32000, 50000, "Lake House", 13000],
    ["Gifts", 10000, 0, "Florist", 5400],
  ] as const;
  const recent = [
    ["Market House", 1, 4250],
    ["Corner Kitchen", 4, 2610],
    ["City Rail", 2, 1500],
    ["North Books", 9, 2400],
  ] as const;
  function recentDay(offset: number) {
    const day = addDays(today, -offset);
    return day < period ? period : day;
  }
  for (const [n, [payee, category, spent]] of recent.entries()) {
    data.transactions.push({
      id: "recent" + n,
      accountId: "checking",
      date: recentDay(n),
      categoryId: "cat" + category,
      payee,
      type: "expense",
      amount: -spent,
    });
  }
  for (const [n, [name, amount, carry, payee, spent]] of categories.entries()) {
    const id = "cat" + n;
    data.categories.push({ id, name });
    data.targets.push({
      categoryId: id,
      from: first,
      amount,
      rollover: !!carry,
    });
    for (let month = 0; month < 7; month++) {
      const start = occurrenceDate(schedule, month);
      const saving =
        Math.floor(((month + 1) * carry) / 6) - Math.floor((month * carry) / 6);
      const historical = carry
        ? amount - saving
        : n === 0
          ? spent
          : Math.round(spent * (0.76 + ((n + month) % 4) * 0.12));
      const current =
        spent - (recent.find(([, category]) => category === n)?.[2] ?? 0);
      data.transactions.push({
        id: id + "t" + month,
        date: month === 6 ? recentDay(4 + n) : addDays(start, n * 2 + 1),
        amount: -(month === 6 ? current : historical),
        accountId: "checking",
        payee,
        categoryId: id,
        type: "expense",
      });
    }
  }
  for (let month = 0; month < 7; month++)
    data.transactions.push({
      id: "pay" + month,
      accountId: "checking",
      date: occurrenceDate(schedule, month),
      amount: 420000,
      payee: "Payroll",
      type: "income",
    });
  const upcoming = [
    ["Internet", 1, -6500, "cat3"],
    ["Paycheck", 4, 182500, undefined],
    ["Car insurance", 6, -11850, "cat2"],
    ["Music", 8, -1299, "cat6"],
  ] as const;
  data.bills = upcoming.map(([name, offset, amount, categoryId], n) => {
    const due = addDays(today, offset);
    return {
      id: "bill" + n,
      accountId: "checking",
      name,
      categoryId,
      amount,
      from: today,
      due,
      repeat: { ...schedule, anchor: due },
      mode: "scheduled",
    };
  });
  // Contrast a shared spending limit, an unbudgeted category (Gifts),
  // and cash held for a goal. Keep the same underlying bank activity.
  data.targets.push(
    {
      categoryId: "cat6",
      from: period,
      amount: 34000,
      include: ["cat7"],
      rollover: false,
    },
    ...["cat7", "cat8", "cat9"].map((categoryId) => ({
      categoryId,
      amount: 0,
      from: period,
      rollover: false,
      inactive: true,
    })),
  );
  migrateBudgets(data);
  const personal = data.budgets?.find((b) => b.id === "cat6");
  if (personal) personal.name = "Personal spending";
  data.funding = [
    {
      id: "household",
      accounts: ["checking"],
      days: 30,
      confirmed: [{ accountId: "checking" }],
    },
  ];
  data.envelopes = [
    {
      id: "trip",
      name: "Summer trip",
      from: period,
      target: 150000,
      categories: ["cat8"],
      due: addDays(period, 180),
      schedule: {
        unit: "month",
        interval: 1,
        anchor: occurrenceDate(schedule, 7),
      },
      contribution: 17500,
    },
  ];
  data.allocations = [
    {
      id: "trip-opening",
      envelopeId: "trip",
      date: period,
      amount: 63000,
      source: "opening",
    },
  ];
  data.categories.push(
    { id: "rent", name: "Rent", parentId: "cat0" },
    { id: "repairs", name: "Repairs", parentId: "cat0" },
    { id: "plumbing", name: "Plumbing", parentId: "repairs" },
    { id: "internet", name: "Internet", parentId: "cat3" },
    { id: "water", name: "Water", parentId: "cat3" },
  );
  data.payees = [
    {
      id: "market",
      name: "Market House",
      aliases: ["Market House Downtown"],
      categoryId: "cat1",
      tags: ["Essentials"],
    },
    {
      id: "cafe",
      name: "Juniper Café",
      aliases: ["Juniper Coffee"],
      categoryId: "cat4",
      tags: ["Weekend"],
    },
  ];
  data.tags = [
    { id: "essentials", name: "Essentials" },
    { id: "weekend", name: "Weekend", reminder: addDays(today, 4) },
  ];
  data.transactions[0].tags = ["Essentials"];
  data.transactions[1].tags = ["Weekend"];
  data.rules = [
    { id: "rail", match: "City Rail", categoryId: "cat2", priority: 0 },
    {
      id: "water",
      match: "City Water",
      categoryId: "cat3",
      priority: 1,
      tags: ["Essentials"],
    },
    {
      id: "books",
      match: "North Books",
      categoryId: "cat9",
      priority: 2,
      paused: true,
    },
  ];
  // Standalone holdings leave the sample spending accounts and budget untouched.
  const months = Array.from({ length: 7 }, (_, i) =>
    occurrenceDate(schedule, i),
  );
  data.assets = [
    {
      id: "fund",
      kind: "holding",
      name: "Broad market fund",
      symbol: "PARK",
      units: "120",
      cost: 1200000,
      currency: "USD",
      date: first,
      activity: [
        {
          id: "purchase",
          kind: "buy",
          date: months[3],
          amount: 216000,
          units: "20",
        },
      ],
    },
    {
      id: "home",
      kind: "property",
      name: "Oak Street home",
      cost: 29000000,
      currency: "USD",
      date: first,
      loanId: "mortgage",
    },
    {
      id: "mortgage",
      kind: "loan",
      name: "Home loan",
      cost: 21000000,
      currency: "USD",
      date: first,
      annualRate: 4,
      months: 240,
      activity: months
        .slice(1)
        .map((date, i) => ({
          id: "payment" + i,
          date,
          kind: "repayment" as const,
          amount: 127256,
          interest: 70000 - i * 192,
        })),
    },
  ];
  data.prices = months.flatMap((start, i) => [
    {
      assetId: "fund",
      id: "quote" + i,
      date: i === 6 ? today : start,
      amount: [10000, 10300, 10150, 10800, 11500, 10900, 11600][i],
      source: "file" as const,
    },
    {
      assetId: "home",
      id: "estimate" + i,
      date: i === 6 ? today : start,
      amount: 29000000 + i * 100000,
      source: "manual" as const,
    },
  ]);
  return data;
}
