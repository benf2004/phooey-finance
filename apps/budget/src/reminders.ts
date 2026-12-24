import type { Data } from "./model";
import { dueDates } from "./planned-postings";
import { addDays } from "./engine-calendar";
import { valuation } from "./wealth";
export const topics = {
  bills: "Upcoming payments",
  tags: "Tag reminders",
  prices: "Price targets",
  invitations: "Invitation activity",
  household: "Household changes",
};
export type Topic = keyof typeof topics;
export type Reminder = { id: string; topic: Topic; text: string };
export function reminders(data: Data, today: string) {
  const list: Reminder[] = [];
  const paid = new Set(data.transactions.map((t) => t.occurrence));
  for (const bill of data.bills)
    for (const date of dueDates(
      bill,
      today,
      addDays(today, 1 + (bill.reminderDays ?? 0)),
    )) {
      const id = bill.id + ":" + date;
      if (!paid.has(id))
        list.push({
          id: "bill:" + id,
          topic: "bills",
          text: bill.name + " · due " + date,
        });
    }
  for (const t of data.tags ?? [])
    if (t.reminder && t.reminder <= today)
      list.push({
        id: "tag:" + t.id + ":" + t.reminder,
        topic: "tags",
        text: t.name + " · " + t.reminder,
      });
  for (const a of data.assets ?? []) {
    if (a.alert == null) continue;
    const v = valuation(data, a, today);
    if (v.alert && v.price)
      list.push({
        id: "price:" + a.id + ":" + v.price.id,
        topic: "prices",
        text: a.name + " · price target reached",
      });
  }
  return list;
}
