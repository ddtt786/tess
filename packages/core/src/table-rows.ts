/**
 * @fileoverview Reads Entry table rows. Running works see `origin` (`data` is reset to it on stop);
 * rows are `{ key, value }` in site-saved works and plain arrays otherwise.
 */

/** A table row: a cell array or a keyed row. */
type RawRow = unknown[] | { value?: unknown } | null | undefined;

/** The part of a table needed to read its rows. */
interface RawTable {
  data?: unknown;
  origin?: unknown;
}

/** Cells of a row as an array, whatever its shape. */
export function tableRowCells(row: RawRow): unknown[] {
  if (Array.isArray(row)) {
    return row;
  }
  const value = (row as { value?: unknown } | null)?.value;
  return Array.isArray(value) ? value : [];
}

/** Rows a table holds when run: `origin` if present, else `data`. */
export function tableRows(table: RawTable | null | undefined): unknown[][] {
  const origin = Array.isArray(table?.origin) ? (table.origin as RawRow[]) : [];
  const data = Array.isArray(table?.data) ? (table.data as RawRow[]) : [];
  const rows = origin.length ? origin : data;
  return rows.map((row) => tableRowCells(row));
}
