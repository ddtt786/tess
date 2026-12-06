/**
 * @fileoverview Data tables for Entry's data analysis blocks: `[field row, data rows…]`,
 * addressed by 1-based row and column (row 1 is the field row).
 */
import { isNumber, num } from './cast.ts';

/** A table row: a cell array or one keyed with the site's row number. */
type RawRow = unknown[] | { value?: unknown } | null | undefined;

/** A table as the work carries it, as far as running needs. */
interface RawTable {
  id?: unknown;
  name?: unknown;
  fields?: unknown;
  data?: unknown;
  origin?: unknown;
  chart?: unknown;
}

/** One chart of a table, as Entry saves it: 0-based columns, -1 for unused. */
export interface ChartSpec {
  type: string;
  title: string;
  xIndex: number;
  yIndex: number;
  categoryIndexes: number[];
}

/** Reads one saved chart. */
function chartOf(raw: unknown): ChartSpec {
  const spec = (raw ?? {}) as Record<string, unknown>;
  const indexes = Array.isArray(spec.categoryIndexes) ? spec.categoryIndexes : [];
  return {
    type: String(spec.type ?? 'bar'),
    title: String(spec.title ?? ''),
    xIndex: Number(spec.xIndex ?? -1),
    yIndex: Number(spec.yIndex ?? -1),
    categoryIndexes: indexes.map((index) => Number(index)).filter((index) => index >= 0),
  };
}

/** Cells as an array, whatever the shape. */
function cellsOf(row: RawRow): Array<string | number> {
  const cells = Array.isArray(row) ? row : (row as { value?: unknown } | null)?.value;
  return Array.isArray(cells) ? (cells as Array<string | number>) : [];
}

export class Table {
  readonly id: string;
  readonly name: string;
  fields: string[];
  /** Data rows only; row 0 in block coordinates is `fields`. */
  rows: Array<Array<string | number>>;
  /** Charts of the table; `테이블 차트 창 열기` picks one by number. */
  charts: ChartSpec[] = [];
  /** Bumped on every change; open windows redraw on it. */
  revision = 0;

  /** Reads a saved table as running sees it: `origin` (Entry resets `data` to it on stop), else `data`. */
  static from(raw: RawTable): Table {
    const origin = Array.isArray(raw.origin) ? (raw.origin as RawRow[]) : [];
    const data = Array.isArray(raw.data) ? (raw.data as RawRow[]) : [];
    const table = new Table(
      String(raw.id ?? ''),
      String(raw.name ?? ''),
      cellsOf(raw.fields as RawRow).map((field) => String(field ?? '')),
      (origin.length ? origin : data).map((row) => cellsOf(row)),
    );
    table.charts = (Array.isArray(raw.chart) ? raw.chart : []).map((spec) => chartOf(spec));
    return table;
  }

  constructor(id: string, name: string, fields: string[], data: Array<Array<string | number>>) {
    this.id = id;
    this.name = name;
    this.fields = fields.slice();
    this.rows = data.map((row) => row.slice());
  }

  /** Row 1 is the field-name row, so data row `i` sits at index `i + 1`. */
  private rowAt(row: number): Array<string | number> | null {
    if (row === 0) {
      return this.fields;
    }
    return this.rows[row - 1] ?? null;
  }

  getValue(row: number, col: number): string | number | null {
    const target = this.rowAt(row);
    if (!target) {
      return null;
    }
    const value = target[col - 1];
    return value === undefined ? null : value;
  }

  isExist(row: number, col: number): boolean {
    return this.getValue(row, col) !== null;
  }

  replaceValue(row: number, col: number, value: string | number): void {
    const target = this.rowAt(row);
    if (target && col >= 1 && col <= target.length) {
      target[col - 1] = value;
      this.revision += 1;
    }
  }

  appendRow(): void {
    this.rows.push(new Array<string>(this.fields.length).fill(''));
    this.revision += 1;
  }

  appendCol(): void {
    this.fields.push('');
    for (const row of this.rows) {
      row.push('');
    }
    this.revision += 1;
  }

  insertRow(index: number): void {
    const at = Math.max(0, Math.min(this.rows.length, index));
    this.rows.splice(at, 0, new Array<string>(this.fields.length).fill(''));
    this.revision += 1;
  }

  insertCol(index: number): void {
    const at = Math.max(0, Math.min(this.fields.length, index - 1));
    this.fields.splice(at, 0, '');
    for (const row of this.rows) {
      row.splice(at, 0, '');
    }
    this.revision += 1;
  }

  deleteRow(index: number): void {
    if (index >= 0 && index < this.rows.length) {
      this.rows.splice(index, 1);
      this.revision += 1;
    }
  }

  deleteCol(index: number): void {
    const at = index - 1;
    if (at >= 0 && at < this.fields.length) {
      this.fields.splice(at, 1);
      for (const row of this.rows) {
        row.splice(at, 1);
      }
      this.revision += 1;
    }
  }

  /** Every value of one column, unparseable entries counted as 0. */
  column(col: number): number[] {
    return this.rows.map((row) => {
      const value = row[col - 1];
      return isNumber(value) ? num(value) : 0;
    });
  }

  /** Pearson correlation between two columns, as `get_coefficient` reports it. */
  coefficient(x: number, y: number): number {
    const left = this.column(x + 1);
    const right = this.column(y + 1);
    const total = Math.min(left.length, right.length);
    if (!total) {
      return 0;
    }
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < total; i += 1) {
      sumX += left[i]!;
      sumY += right[i]!;
    }
    const meanX = sumX / total;
    const meanY = sumY / total;
    let covariance = 0;
    let varianceX = 0;
    let varianceY = 0;
    for (let i = 0; i < total; i += 1) {
      const dx = left[i]! - meanX;
      const dy = right[i]! - meanY;
      covariance += dx * dy;
      varianceX += dx * dx;
      varianceY += dy * dy;
    }
    const denominator = Math.sqrt(varianceX * varianceY);
    return denominator === 0 ? 0 : covariance / denominator;
  }
}

/** `DataTable.getColumnIndex` — a number stays a number, letters count base 26. */
export function columnIndex(value: unknown): number {
  if (isNumber(value)) {
    return parseFloat(String(value));
  }
  const text = String(value ?? '');
  if (!text || /[^A-Za-z]|\s/.test(text)) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    total += (text.toUpperCase().charCodeAt(i) - 64) * Math.pow(26, text.length - i - 1);
  }
  return total;
}

/** `Entry.Utils.cellToRowCol` — `"B3"` is column 2, row 3. */
export function cellToRowCol(cell: string): { row: number; col: number } {
  const match = /^([A-Za-z]+)(\d+)$/.exec(cell.trim());
  if (!match) {
    return { row: 0, col: 0 };
  }
  return { col: columnIndex(match[1]!), row: Number(match[2]) };
}
