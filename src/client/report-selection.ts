export type Flow = "income" | "expense" | "net";
export const flowNames = { income: "Income", expense: "Expenses", net: "Net" };
export type Selection = {
  title: string;
  currency: string;
  from: string;
  to: string;
  flow: Flow;
  category?: string;
  business?: boolean;
};

export function reportQuery(selection: Selection) {
  const { currency, from, to, flow, category, business } = selection;
  const query = new URLSearchParams({ currency, from, to, flow, pending: "0" });
  if (category) query.set("category", category);
  if (business) query.set("business", "1");
  return query.toString();
}

export function shortDate(date: string) {
  return new Date(date + "T12:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}
export function dateRangeLabel(from: string, to: string) {
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return (
    shortDate(from) +
    (sameYear ? "" : ", " + from.slice(0, 4)) +
    " – " +
    shortDate(to) +
    ", " +
    to.slice(0, 4)
  );
}

export function dateSpan(year: number, month = 1, months = 12) {
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month - 1 + months, 0));
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  };
}
