import { downloadZip } from "client-zip";

// Excel's Open XML format is a ZIP of related XML parts. Keep the writer
// local to the export and generate only the features these sheets use.
const ns = "http://schemas.openxmlformats.org";
const main = ns + "/spreadsheetml/2006/main";
const rel = ns + "/officeDocument/2006/relationships";
const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const xml = (s: string) =>
  s
    .replace(
      /[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
      "",
    )
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const fonts = [
  ["342439", 10, ""],
  ["492341", 14, "<b/>"],
  ["725B70", 10, "<i/>"],
  ["FFFFFF", 10, "<b/>"],
  ["44233E", 10, "<b/>"],
  ["11634F", 10, "<b/>"],
  ["B8A9B7", 10, ""],
];
const colors = ["492341", "F9F5F8", "E1F2EB", "F0E5EE"];
const moneyFormat = '"$"#,##0.00;[Red]("$"#,##0.00);"$"0.00';

function format(
  font = 0,
  fill = 0,
  numFmt = 0,
  align = "left",
  border = 0,
  wrap = false,
) {
  return `<xf xfId="0" fontId="${font}" fillId="${fill}" numFmtId="${numFmt}" borderId="${border}" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyNumberFormat="1"><alignment horizontal="${align}" vertical="center" wrapText="${Number(wrap)}"/></xf>`;
}
const styles = {
  normal: format(),
  title: format(1, 0, 0, "left", 1),
  brand: format(4, 0, 0, "right", 1),
  note: format(2),
  section: format(4, 5),
  gutter: format(6),
  header: format(3, 2, 0, "center", 2),
  text: format(0, 0, 0, "left", 0, true),
  stripe: format(0, 3, 0, "left", 0, true),
  date: format(0, 0, 165, "center"),
  stripeDate: format(0, 3, 165, "center"),
  usd: format(0, 0, 164, "right"),
  stripeUsd: format(0, 3, 164, "right"),
  total: format(5, 4),
  totalDate: format(5, 4, 165, "center"),
  totalCount: format(5, 4, 3, "center"),
  totalUsd: format(5, 4, 164, "right"),
};
const styleIds = Object.keys(styles);
const styleSheet = `<styleSheet xmlns="${main}">
<numFmts count="2"><numFmt numFmtId="164" formatCode="${xml(moneyFormat)}"/><numFmt numFmtId="165" formatCode="mmm d, yyyy"/></numFmts>
<fonts count="${fonts.length}">${fonts.map(([color, size, emphasis]) => `<font><name val="Helvetica Neue"/>${emphasis}<color rgb="FF${color}"/><sz val="${size}"/></font>`).join("")}</fonts>
<fills count="${colors.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${colors.map((c) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor indexed="64"/></patternFill></fill>`).join("")}</fills>
<borders count="3"><border/><border><bottom style="thin"><color rgb="FFD3BFD0"/></bottom></border><border><right style="thin"><color rgb="FFFFFFFF"/></right></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${styleIds.length}">${Object.values(styles).join("")}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

type Style = keyof typeof styles;
type Value =
  | string
  | number
  | Date
  | { formula: string; value: number; format?: "totalDate" | "totalCount" };
type Line = {
  cells: Value[];
  style?: Style;
  height?: number;
  section?: boolean;
  striped?: boolean;
};
export type Sheet = {
  name: string;
  widths: number[];
  lines: Line[];
  filter?: string;
};

export const excelDate = (date: Date) => date.getTime() / 86400000 + 25569;

function cell(value: Value, address: string, style: Style) {
  const start = `<c r="${address}" s="${styleIds.indexOf(style)}"`;
  // Text is never promoted to a formula, even when a payee starts with "=".
  if (typeof value === "string") {
    if (!value) return start + "/>";
    const text = xml(
      value.replace(/_x[\da-f]{4}_/gi, (m) => "_x005F_" + m.slice(1)),
    );
    return (
      start + ` t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`
    );
  }
  if (value instanceof Date) return start + `><v>${excelDate(value)}</v></c>`;
  if (typeof value === "number") return start + `><v>${value}</v></c>`;
  return start + `><f>${xml(value.formula)}</f><v>${value.value}</v></c>`;
}

const col = (i: number) => String.fromCharCode(66 + i); // column A is the margin
function cellStyle(
  v: Value,
  style: Style | undefined,
  striped: boolean,
  last: boolean,
): Style {
  if (style === "title" && last) return "brand";
  if (typeof v === "object" && "format" in v && v.format) return v.format;
  if (style === "total" && typeof v !== "string") return "totalUsd";
  if (style) return style;
  if (typeof v === "string") return striped ? "stripe" : "text";
  if (v instanceof Date) return striped ? "stripeDate" : "date";
  return striped ? "stripeUsd" : "usd";
}

function worksheet({ widths, lines, filter }: Sheet) {
  const rows = lines
    .map(({ cells, style, height, section, striped }, index) => {
      const n = index + 1;
      let contents = section ? cell("x", "A" + n, "gutter") : "";
      for (const [i, v] of cells.entries()) {
        const role = cellStyle(v, style, !!striped, i === widths.length - 1);
        contents += cell(v, col(i) + n, role);
      }
      return `<row r="${n}"${height ? ` ht="${height}" customHeight="1"` : ""}>${contents}</row>`;
    })
    .join("");
  const cols = [2, ...widths]
    .map(
      (w, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`,
    )
    .join("");
  return `<worksheet xmlns="${main}">
    <sheetPr><tabColor rgb="${filter ? "FFC09FB7" : "FF492341"}"/><pageSetUpPr fitToPage="1"/></sheetPr>
    <sheetViews><sheetView workbookViewId="0" showGridLines="0">${filter ? '<pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A7" sqref="A7"/>' : ""}</sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="20"/>
    <cols>${cols}</cols><sheetData>${rows}</sheetData>
    ${filter ? `<autoFilter ref="${filter}"/>` : ""}
    <pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
  </worksheet>`;
}

function relationships(parts: string[][]) {
  return `<Relationships xmlns="${ns}/package/2006/relationships">${parts
    .map(
      ([kind, target], i) =>
        `<Relationship Id="rId${i + 1}" Type="${rel}/${kind}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`;
}

export async function excelFile(sheets: Sheet[]) {
  const paths = sheets.map((_, i) => `worksheets/sheet${i + 1}.xml`);
  const contentTypes = `<Types xmlns="${ns}/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>
    <Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>
    ${paths.map((path) => `<Override PartName="/xl/${path}" ContentType="${type}.worksheet+xml"/>`).join("")}
  </Types>`;
  const book = `<workbook xmlns="${main}" xmlns:r="${rel}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets
    .map(
      (sheet, i) =>
        `<sheet name="${xml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
    )
    .join("")}</sheets><calcPr calcMode="auto" fullCalcOnLoad="1"/></workbook>`;
  const zip = await downloadZip([
    { name: "[Content_Types].xml", input: contentTypes },
    {
      name: "_rels/.rels",
      input: relationships([["officeDocument", "xl/workbook.xml"]]),
    },
    { name: "xl/workbook.xml", input: book },
    {
      name: "xl/_rels/workbook.xml.rels",
      input: relationships([
        ...paths.map((path) => ["worksheet", path]),
        ["styles", "styles.xml"],
      ]),
    },
    { name: "xl/styles.xml", input: styleSheet },
    ...sheets.map((sheet, i) => ({
      name: "xl/" + paths[i],
      input: worksheet(sheet),
    })),
  ]).blob();
  return zip.slice(0, zip.size, type + ".sheet");
}
