import { decode, normalizeStatement } from "./file-codecs";
export { statementText } from "./file-codecs";
import { strToU8, strFromU8, zipSync } from "fflate";
import { encodeCSV } from "../../../../packages/shared/csv";
import { inputFor } from "../currency";
import type { Data, Transaction } from "../model";
import { pathAt } from "../planning";

type Cell = number | string | undefined;
export function transactionRows(
  data: Data,
  transactions: Transaction[],
): Cell[][] {
  const accounts = new Map(data.accounts.map((a) => [a.id, a]));
  return [
    [
      "Date",
      "Payee",
      "Amount",
      "Currency",
      "Type",
      "Account",
      "Category",
      "Notes",
      "Tags",
      "Pending",
      "Transaction ID",
      "Account ID",
      "Category ID",
      "Transfer ID",
      "Refund of",
      "Refund split",
      "Group",
      "Splits",
      "Time",
      "Method",
      "Location",
      "URL",
      "Reference",
      "Excluded",
      "Payment ID",
      "Original currency",
      "Original minor units",
      "Transfer allocation",
    ],
    ...transactions.map((t) => {
      const a = accounts.get(t.accountId)!;
      return [
        t.date,
        t.payee,
        Number(inputFor(t.amount, a.currency)),
        a.currency,
        t.type,
        a.name,
        t.categoryId ? pathAt(data.categories, t.categoryId, t.date) : "",
        t.note,
        t.tags ? JSON.stringify(t.tags) : "",
        t.pending ? "true" : "false",
        t.id,
        t.accountId,
        t.categoryId,
        t.transferId,
        t.refundOf,
        t.refundSplit,
        t.groupId,
        t.splits ? JSON.stringify(t.splits) : "",
        t.time,
        t.method,
        t.location,
        t.url,
        t.reference,
        t.excluded ? "true" : "false",
        t.paymentId,
        t.originalCurrency,
        t.originalAmount,
        t.transferOrigin?.allocated ? JSON.stringify(t.transferOrigin) : "",
      ];
    }),
  ];
}
export function downloadFile(
  name: string,
  contents: string | Uint8Array,
  type: string,
) {
  const blob = new Blob(
    [typeof contents === "string" ? contents : new Uint8Array(contents)],
    { type },
  );
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export const templateHeaders = [
  "Date",
  "Payee",
  "Amount",
  "Category",
  "Type",
  "Account",
  "Currency",
  "Tags",
  "Notes",
  "Reference",
  "Pending",
];

export function blankTemplate(format: "csv" | "xlsx") {
  const rows = [templateHeaders];
  return format === "csv" ? encodeCSV(rows) : workbook(rows);
}
export function downloadTemplate(format: "csv" | "xlsx") {
  downloadFile(
    "phooey-budget-template." + format,
    blankTemplate(format),
    format === "csv"
      ? "text/csv;charset=utf-8"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
}

export function exportTransactions(
  data: Data,
  transactions: Transaction[],
  format: "csv" | "xlsx" = "csv",
) {
  const rows = transactionRows(data, transactions);
  if (format === "csv")
    downloadFile(
      "phooey-budget.csv",
      encodeCSV(rows),
      "text/csv;charset=utf-8",
    );
  else {
    const ids = new Set(transactions.map((t) => t.accountId));
    const categoryIds = new Set(
      transactions.flatMap((t) => [
        t.categoryId,
        t.transferOrigin?.categoryId,
        ...(t.splits ?? []).map((s) => s.categoryId),
      ]),
    );
    const related = [
      {
        name: "Accounts",
        rows: [
          ["Account ID", "Account", "Currency"],
          ...data.accounts
            .filter((a) => ids.has(a.id))
            .map((a) => [a.id, a.name, a.currency]),
        ],
      },
      {
        name: "Categories",
        rows: [
          ["Category ID", "Category", "Parent ID"],
          ...data.categories
            .filter((c) => categoryIds.has(c.id))
            .map((c) => [c.id, c.name, c.parentId]),
        ],
      },
      {
        name: "Splits",
        rows: [
          [
            "Transaction ID",
            "Split index",
            "Category ID",
            "Minor units",
            "Notes",
            "Tags",
          ],
          ...transactions.flatMap((t) =>
            (t.splits ?? []).map((s, i) => [
              t.id,
              i,
              s.categoryId,
              s.amount,
              s.note,
              s.tags ? JSON.stringify(s.tags) : "",
            ]),
          ),
        ],
      },
    ];
    downloadFile(
      "phooey-budget.xlsx",
      workbook(rows, related),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  }
}

const xml = (s: string) =>
  s
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
function letter(i: number): string {
  return (
    (i >= 26 ? letter(Math.floor(i / 26) - 1) : "") +
    String.fromCharCode((i % 26) + 65)
  );
}
// Portable Open XML. Only numbers and inline strings are emitted. Untrusted
// payees and notes can never become formulas, links or external references.
export function workbook(
  rows: Cell[][],
  related: { name: string; rows: Cell[][] }[] = [],
) {
  const list = [{ name: "Transactions", rows }, ...related];
  const ns = "http://schemas.openxmlformats.org/";
  const rel = ns + "officeDocument/2006/relationships";
  const types = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
  const main = ns + "spreadsheetml/2006/main";
  const relationship = (type: string, target: string) =>
    strToU8(
      '<Relationships xmlns="' +
        ns +
        'package/2006/relationships"><Relationship Id="rId1" Type="' +
        rel +
        "/" +
        type +
        '" Target="' +
        target +
        '"/></Relationships>',
    );
  const sheet = (rows: Cell[][]) => {
    const cells = rows
      .map(
        (row, i) =>
          '<row r="' +
          (i + 1) +
          '">' +
          row
            .map((value, j) => {
              const ref = '<c r="' + letter(j) + (i + 1) + '"';
              return typeof value === "number"
                ? ref + "><v>" + value + "</v></c>"
                : ref +
                    ' t="inlineStr"><is><t xml:space="preserve">' +
                    xml(value ?? "") +
                    "</t></is></c>";
            })
            .join("") +
          "</row>",
      )
      .join("");
    return strToU8(
      '<worksheet xmlns="' +
        main +
        '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="15" customWidth="1"/><col min="2" max="2" width="31" customWidth="1"/><col min="3" max="27" width="19" customWidth="1"/></cols><sheetData>' +
        cells +
        '</sheetData><autoFilter ref="A1:' +
        letter(rows[0].length - 1) +
        rows.length +
        '"/></worksheet>',
    );
  };
  return zipSync(
    {
      "[Content_Types].xml": strToU8(
        '<Types xmlns="' +
          ns +
          'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
          types +
          'sheet.main+xml"/>' +
          list
            .map(
              (_, i) =>
                '<Override PartName="/xl/worksheets/sheet' +
                (i + 1) +
                '.xml" ContentType="' +
                types +
                'worksheet+xml"/>',
            )
            .join("") +
          "</Types>",
      ),
      "_rels/.rels": relationship("officeDocument", "xl/workbook.xml"),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<Relationships xmlns="' +
          ns +
          'package/2006/relationships">' +
          list
            .map(
              (_, i) =>
                '<Relationship Id="rId' +
                (i + 1) +
                '" Type="' +
                rel +
                '/worksheet" Target="worksheets/sheet' +
                (i + 1) +
                '.xml"/>',
            )
            .join("") +
          "</Relationships>",
      ),
      "xl/workbook.xml": strToU8(
        '<workbook xmlns="' +
          main +
          '" xmlns:r="' +
          rel +
          '"><sheets>' +
          list
            .map(
              (s, i) =>
                '<sheet name="' +
                xml(s.name) +
                '" sheetId="' +
                (i + 1) +
                '" r:id="rId' +
                (i + 1) +
                '"/>',
            )
            .join("") +
          "</sheets></workbook>",
      ),
      ...Object.fromEntries(
        list.map((s, i) => [
          "xl/worksheets/sheet" + (i + 1) + ".xml",
          sheet(s.rows),
        ]),
      ),
    },
    { level: 4 },
  );
}

function openWorkbook(files: Record<string, Uint8Array>) {
  function doc(path: string) {
    if (!files[path]) throw Error("The Excel workbook is missing a worksheet.");
    const text = strFromU8(files[path]);
    if (/<!DOCTYPE|<!ENTITY/i.test(text))
      throw Error("Unsupported XML in Excel file.");
    const d = new DOMParser().parseFromString(text, "application/xml");
    if (d.querySelector("parsererror")) throw Error("Invalid Excel worksheet.");
    return d;
  }
  const book = doc("xl/workbook.xml");
  const rels = doc("xl/_rels/workbook.xml.rels");
  const strings = files["xl/sharedStrings.xml"]
    ? Array.from(
        doc("xl/sharedStrings.xml").querySelectorAll("si"),
        (s) => s.textContent ?? "",
      )
    : [];
  const epoch = book.querySelector("workbookPr")?.getAttribute("date1904");
  return Array.from(book.querySelectorAll("sheet"), (sheet, index) => {
    const ref = sheet.getAttribute("r:id");
    const target =
      Array.from(rels.querySelectorAll("Relationship"))
        .find((r) => r.getAttribute("Id") === ref)
        ?.getAttribute("Target") ?? "";
    return {
      name: sheet.getAttribute("name") ?? "Sheet " + (index + 1),
      read() {
        const x = doc(
          target.startsWith("/xl/") ? target.slice(1) : "xl/" + target,
        );
        if (x.querySelector("f"))
          throw Error(
            "This worksheet contains formulas. Paste values into a new sheet and import that instead.",
          );
        const matrix: string[][] = [];
        for (const row of x.querySelectorAll("sheetData row")) {
          if (matrix.length >= 5001)
            throw Error("Choose a worksheet with at most 5,000 transactions.");
          const out: string[] = [];
          for (const cell of row.querySelectorAll("c")) {
            const col = cell.getAttribute("r")?.match(/^[A-Z]+/)?.[0];
            const i = col
              ? [...col].reduce((n, s) => n * 26 + s.charCodeAt(0) - 64, 0) - 1
              : out.length;
            if (i > 100)
              throw Error("Use a worksheet with at most 101 columns.");
            const type = cell.getAttribute("t"),
              v = cell.querySelector("v")?.textContent ?? "";
            let val =
              type === "inlineStr"
                ? (cell.querySelector("is")?.textContent ?? "")
                : type === "s"
                  ? (strings[Number(v)] ?? "")
                  : v;
            if (
              matrix.length &&
              /^(?:date|posted|posting date|transaction date)$/i.test(
                matrix[0][i],
              ) &&
              /^\d{4,6}(\.\d+)?$/.test(val)
            )
              val = new Date(
                (Math.floor(Number(val)) -
                  (epoch === "1" || epoch === "true" ? 24107 : 25569)) *
                  86400000,
              )
                .toISOString()
                .slice(0, 10);
            while (out.length < i) out.push("");
            out[i] = val;
          }
          if (out.some((v) => v.trim())) matrix.push(out);
        }
        return normalizeStatement(matrix);
      },
    };
  });
}

async function readFile(
  file: File,
): Promise<Awaited<ReturnType<typeof decode>>> {
  if (typeof Worker === "undefined") return decode(file);
  const thread = new Worker(new URL("./file-worker.ts", import.meta.url), {
    type: "module",
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<Awaited<ReturnType<typeof decode>>>(
      (resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              Error("Statement took too long to read. Choose a smaller file."),
            ),
          30000,
        );
        thread.onerror = () =>
          reject(Error("Could not start the file reader."));
        thread.onmessage = (event) =>
          event.data.error
            ? reject(Error(event.data.error))
            : resolve(event.data.value);
        thread.postMessage(file);
      },
    );
  } finally {
    clearTimeout(timer);
    thread.terminate();
  }
}
export async function statementFile(file: File) {
  const result = await readFile(file);
  return typeof result === "string"
    ? [{ name: file.name, read: () => result }]
    : openWorkbook(result);
}
