import type { Data } from "../model";
import type { JobContext } from "./jobs-common";
import { check } from "./helpers";
import { rate, type Rate } from "../wealth";
export function parseRates(xml: string, d: Data) {
  const date = /\btime=['"](\d{4}-\d\d-\d\d)['"]/.exec(xml)?.[1];
  if (!date) throw Error("ECB date missing");
  const units = new Map<string, number>([["EUR", 1]]);
  for (const match of xml.matchAll(
    /currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g,
  ))
    if (Number(match[2]) > 0) units.set(match[1], Number(match[2]));
  const to = d.settings.currency,
    base = units.get(to);
  if (!base) return [];
  const records: Rate[] = [];
  for (const from of foreign(d)) {
    const unit = units.get(from);
    if (!unit) continue;
    records.push(
      rate.parse({
        id: ["ecb", from, to, date].join("-"),
        date,
        from,
        to,
        value: (base / unit).toFixed(10),
        source: "ecb",
      }),
    );
  }
  return records;
}
function foreign(d: Data) {
  return new Set(
    [...d.accounts, ...(d.assets ?? [])]
      .map((a) => a.currency)
      .filter((c) => c !== d.settings.currency),
  );
}
export async function updateRates(
  ctx: JobContext,
  data: Data,
  automatic = false,
) {
  if (!foreign(data).size) {
    check(automatic, 400, "Add a foreign account or asset first.");
    return;
  }
  const response = await fetch(
    "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
    {
      redirect: "error",
      signal: AbortSignal.timeout(6000),
      cf: { cacheEverything: true, cacheTtl: 3600 },
    },
  );
  check(response.ok, 503, "Reference rates unavailable.");
  const records = parseRates(await response.text(), data);
  check(
    automatic || records.length,
    400,
    "The ECB does not publish a rate for these currencies.",
  );
  const added = records.filter((r) => !data.rates?.some((p) => p.id === r.id));
  if (!added.length) return;
  const role = await ctx.authorize(ctx.actorId);
  check(role && role !== "viewer", 403, "Editor access required.");
  (data.rates ??= []).push(...added);
  await ctx.save(data);
}
