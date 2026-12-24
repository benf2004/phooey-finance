import { unzipSync } from "fflate";
import { parseCSV } from "../../../../packages/shared/csv";
function archive(buf: Uint8Array) {
  let total = 0,
    count = 0;
  const files = unzipSync(buf, {
    filter(f) {
      if (++count > 500 || (total += f.originalSize) > 24_000_000)
        throw Error("Use a smaller workbook.");
      if (/\.bin$|macrosheet|externalLinks/i.test(f.name))
        throw Error(
          "Save a values-only .xlsx without macros or external links.",
        );
      return /^xl\/(workbook\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml|_rels\/workbook\.xml\.rels)$/.test(
        f.name,
      );
    },
  });
  return files;
}
// Normalize browser-local data without double-escaping amounts. Only
// downloadable CSV needs apostrophe prefixes, internal CSV is parsed as data.
export const asCSV = (matrix: string[][]) =>
  matrix
    .map((row) => row.map((v) => '"' + v.replaceAll('"', '""') + '"').join(","))
    .join("\r\n");
export function normalizeStatement(rows: string[][]) {
  if (rows.length < 2)
    throw Error("Include a header and at least one transaction.");
  const headers = rows[0].map((v) => v.trim().toLowerCase());
  const index = (name: string) => headers.indexOf(name);
  if (index("inflow") >= 0 && index("outflow") >= 0) {
    const clean = (s: string) =>
      (s || "0").replace(/^\s*[$€£¥￥]\s*/, "").trim();
    const zero = (s: string) => /^(?:[A-Za-z]{3}\s*)?0+(\.0+)?$/.test(s);
    return asCSV([
      ["Date", "Payee", "Amount", "Category", "Notes"],
      ...rows.slice(1).map((row) => {
        const incoming = clean(row[index("inflow")]),
          outgoing = clean(row[index("outflow")]);
        return [
          row[index("date")] ?? "",
          row[index("payee")] ?? "",
          !zero(incoming) && !zero(outgoing)
            ? ""
            : !zero(incoming)
              ? incoming
              : "-" + outgoing,
          row[index("category")] ?? "",
          row[index("memo")] ?? "",
        ];
      }),
    ]);
  }
  if (
    index("amount") >= 0 &&
    index("payment_type") >= 0 &&
    index("date") >= 0
  ) {
    return asCSV([
      [
        "Date",
        "Payee",
        "Amount",
        "Currency",
        "Category",
        "Notes",
        "Tags",
        "Type",
      ],
      ...rows
        .slice(1)
        .map((row) => [
          row[index("date")]?.split(/[T ]/)[0] ?? "",
          row[index("payee")] ||
            row[index("note")] ||
            row[index("category")] ||
            "",
          row[index("amount")] ?? "",
          row[index("currency")] ?? "",
          row[index("category")] ?? "",
          row[index("note")] ?? "",
          row[index("labels")] ?? "",
          row[index("type")] ?? "",
        ]),
    ]);
  }
  return asCSV(rows);
}
export function statementText(input: string) {
  const text = input.replace(/^\uFEFF/, "");
  if (/<OFX[\s>]/i.test(text)) {
    const currency =
      text.match(/<CURDEF>\s*([a-z]{3})\b/i)?.[1]?.toUpperCase() ?? "";
    const entries = text
      .split(/<STMTTRN>/i)
      .slice(1)
      .map((block) => {
        const item = block.split(/<\/STMTTRN>/i)[0];
        const read = (key: string) =>
          item
            .match(new RegExp("<" + key + ">([^<\\r\\n]*)", "i"))?.[1]
            .trim()
            .replaceAll("&amp;", "&") ?? "";
        const day = read("DTPOSTED");
        return [
          day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6, 8),
          read("NAME") || read("MEMO"),
          read("TRNAMT"),
          read("MEMO"),
          read("FITID"),
          currency,
        ];
      });
    if (!entries.length || text.split(/<BANKTRANLIST>/i).length > 2)
      throw Error("Export one account statement at a time.");
    return asCSV([
      ["Date", "Payee", "Amount", "Notes", "Reference", "Currency"],
      ...entries,
    ]);
  }
  if (/^!Type:/im.test(text)) {
    const entries = text
      .split(/^\^\s*$/m)
      .filter((row) => /^D/m.test(row))
      .map((row) => {
        const get = (key: string) =>
          row.match(new RegExp("^" + key + "(.*)$", "m"))?.[1]?.trim() ?? "";
        return [
          get("D").replace(/'(\d\d)$/, "/20$1"),
          get("P") || get("M"),
          get("T"),
          get("M"),
          get("L"),
        ];
      });
    return asCSV([
      ["Date", "Payee", "Amount", "Notes", "Category"],
      ...entries,
    ]);
  }
  const first = text.split(/\r?\n/, 1)[0];
  if (!first.includes(",") && /[;\t]/.test(first)) {
    const delim = first.includes("\t") ? "\t" : ";";
    let converted = "",
      quoted = false;
    for (const c of text) {
      if (c === '"') quoted = !quoted;
      if (!quoted && c === ",")
        throw Error("Export a comma-delimited CSV with quoted fields.");
      converted += c === delim && !quoted ? "," : c;
    }
    return normalizeStatement(parseCSV(converted));
  }
  return normalizeStatement(parseCSV(text));
}

export async function decode(file: File) {
  if (file.size > 5_000_000) throw Error("Choose a file smaller than 5 MB.");
  if (/\.xlsx$/i.test(file.name))
    return archive(new Uint8Array(await file.arrayBuffer()));
  if (/\.(xls|xlsm|mny)$/i.test(file.name))
    throw Error(
      "Convert Money files with the offline MoneyCsv helper or export QIF. Use XLSX for workbooks.",
    );
  return statementText(await file.text());
}
