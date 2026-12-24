export type ReportEntry = {
  amount: number;
  type: string;
  currency: string;
  posted: string;
  category_id: string | null;
  category_name: string | null;
  tax_treatment: string;
};

export function summarizeReport(rows: ReportEntry[]) {
  const currencies = [...new Set(rows.map((r) => r.currency))];
  const groups: Record<
    string,
    {
      income: number;
      expenses: number;
      net: number;
      businessIncome: number;
      businessExpenses: number;
      months: Record<
        string,
        {
          income: number;
          expenses: number;
          hasIncome?: boolean;
          hasExpenses?: boolean;
        }
      >;
      categories: Record<string, { name: string; amount: number }>;
    }
  > = {};
  for (const r of rows) {
    const g = (groups[r.currency] ??= {
      income: 0,
      expenses: 0,
      net: 0,
      businessIncome: 0,
      businessExpenses: 0,
      months: {},
      categories: {},
    });
    const month = (g.months[r.posted.slice(0, 7)] ??= {
      income: 0,
      expenses: 0,
    });
    if (r.type === "income") {
      month.hasIncome = true;
      g.income += r.amount;
      month.income += r.amount;
    }
    if (r.type === "expense") {
      month.hasExpenses = true;
      g.expenses -= r.amount;
      month.expenses -= r.amount;
      const cat = (g.categories[r.category_id ?? "uncategorized"] ??= {
        name: r.category_name ?? "Uncategorized",
        amount: 0,
      });
      cat.amount -= r.amount;
    }
    if (r.type !== "transfer") {
      g.net += r.amount;
      if (r.tax_treatment === "business_income") g.businessIncome += r.amount;
      if (r.tax_treatment === "business_expense")
        g.businessExpenses -= r.amount;
    }
  }
  return { currencies, groups };
}
