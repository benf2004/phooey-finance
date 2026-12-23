import type { ReactNode } from "react";
export type GridColumn<R> = {
  key: string;
  title: string;
  value: (row: R) => string;
  display?: (row: R) => ReactNode;
  options?: { value: string; label: string }[];
  type?: "tags" | "number" | "date";
  width?: number;
  save?: (row: R, draft: string) => Promise<void>;
  locked?: (row: R) => boolean;
};

export type Cell = { row: string; column: string };
export const sameCell = (a: Cell | null, b: Cell) =>
  a?.row === b.row && a.column === b.column;
export function columnWidth<R>(col: GridColumn<R>) {
  return (
    col.width ??
    (col.type === "number"
      ? 130
      : col.type === "date"
        ? 124
        : ["description", "notes", "pattern"].includes(col.key)
          ? 280
          : 180)
  );
}
export function columnLetter(index: number): string {
  return index < 26
    ? String.fromCharCode(65 + index)
    : columnLetter(Math.floor(index / 26) - 1) + columnLetter(index % 26);
}

export function gridDestination(
  rows: { id: string }[],
  columns: { key: string }[],
  cell: Cell,
  dr: number,
  dc: number,
  tab = false,
): Cell {
  let ri = rows.findIndex((row) => row.id === cell.row) + dr;
  let ci = columns.findIndex((col) => col.key === cell.column) + dc;
  if (tab && ci >= columns.length) {
    ci = 0;
    ri++;
  }
  if (tab && ci < 0) {
    ci = columns.length - 1;
    ri--;
  }
  if (ri < 0 || ri >= rows.length || ci < 0 || ci >= columns.length)
    return cell;
  return { row: rows[ri].id, column: columns[ci].key };
}
