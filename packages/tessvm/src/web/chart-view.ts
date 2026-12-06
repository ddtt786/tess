/**
 * @fileoverview Table and chart windows: Entry's popups (`ModalTable` / `ModalChart` from
 * `DataTable.showTable` / `showChart`) in the runner's paper-card look. Work text goes in via `textContent` only; shapes use
 * our own numbers.
 */
import type { ChartLike, TableLike } from '../render/overlay.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Series colours on the paper card, in fixed order; twelve like Entry's `GRAPH_COLOR`. */
const COLORS = [
  '#10a878', '#e8673b', '#7a4ce8', '#d99a0b', '#3d7fe0', '#e2588f',
  '#0797b3', '#a86b2d', '#b08cf0', '#6f9a1e', '#d4507a', '#3a5fcd',
];
const INK = '#1e2b24';
const PAPER = '#fbfaf4';
/** Pencil grey for axes and ticks; a lighter line for the grid. */
const RULE = '#b9bfae';
const GRID = '#ebe8dc';
/** Approximate y-axis tick count; spacing snaps to 1/2/5 multiples. */
const TICKS = 10;
/** Width of one x-axis label, in pixels. */
const LABEL_ROOM = 44;
/** Line chart dots are omitted beyond this many rows. */
const DOT_LIMIT = 60;

/** Popup size in pixels, as Entry lays it out. */
const MODAL_WIDTH = 752;
const MODAL_HEIGHT = 601;
/** Plot sizes Entry gives each chart kind (`ModalChart` chartSize). */
const PLOT_SIZE = { axis: { width: 700, height: 275 }, pie: { width: 448, height: 310 } };

/** Table sheet geometry (entrysheet viewer). */
const ROW_HEIGHT = 31;
const SHEET_HEIGHT = 389;
/** Rows drawn beyond the visible ones on each side. */
const ROW_SLACK = 8;

const TEXT = {
  table: '테이블 보기',
  chart: '차트 보기',
  stop: '작품 정지하기',
  pause: '작품 일시정지',
  restart: '작품 다시 시작',
  xAxis: '가로축',
  yAxis: '세로축',
  column: '열 이름',
  legend: '계열',
  total: '총합',
  unable: '차트로 표현할 수 없습니다.',
  pickChart: '차트 고르기',
  pickTable: '테이블 고르기',
  close: '닫기',
};

const ICON = {
  close: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 6.4 C 10 10, 14 13.6, 18 17.6 M17.6 6 C 13.8 9.8, 10 14, 6.2 18' fill='none' stroke='%231e2b24' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
  table: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'%3E%3Cpath d='M9 6 C 14 4.5, 24 5.5, 31 6.4 C 31.6 13, 31.4 22, 30.6 30.6 C 22 31.4, 15 31, 9.4 30.4 C 8.6 22, 8.8 13, 9 6 Z M9.2 13 C 16 12.4, 24 12.8, 31 13.2 M9.3 21.6 C 16 21, 24 21.4, 30.8 21.9 M18 6.2 C 17.6 14, 17.8 22, 18.2 30.6' fill='none' stroke='%231e2b24' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
  chart: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'%3E%3Cpath d='M8 7 C 7.6 15, 7.8 24, 8.4 32 C 17 32.4, 25 32.2, 33 31.6 M13 26 C 15 21, 17 18.6, 20 21 C 23 23.4, 25 15, 30 11' fill='none' stroke='%231e2b24' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
  chevron: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 9.5 C 8.4 11.8, 10 13.4, 12 15.4 C 14 13.4, 15.8 11.6, 18 9.4' fill='none' stroke='%231e2b24' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
  stop: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6.6 6.4 C 10 6, 14 6.2, 17.6 6.6 C 18 10, 17.8 14, 17.4 17.6 C 14 18, 10 17.8, 6.4 17.4 C 6 14, 6.2 10, 6.6 6.4 Z' fill='none' stroke='%231e2b24' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
  pause: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M8.6 6 C 8.4 10, 8.6 14, 8.8 18 M15.4 6.2 C 15.6 10, 15.4 14, 15.2 18' fill='none' stroke='%231e2b24' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
  start: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M7.4 5.6 C 11.6 8, 15 10, 18.4 12 C 15 14, 11.4 16, 7.6 18.4 C 7.2 14, 7.2 10, 7.4 5.6 Z' fill='none' stroke='%231e2b24' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
  rule: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 6' preserveAspectRatio='none'%3E%3Cpath d='M0 3 C 40 1, 80 5, 120 3 S 200 1, 240 3 S 290 5, 300 3' stroke='%23b9bfae' stroke-width='1.5' fill='none' vector-effect='non-scaling-stroke'/%3E%3C/svg%3E\")",
};

export const CHART_WINDOW_STYLE = `
/* The runner's paper card over a dimmed page: pen strokes for outlines and
   icons, a highlighter for what is chosen. Plain pixels, scaled down to fit. */
.tessvm-chart {
  --tessvm-modal-scale: 1;
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding: 0;
  background: rgba(30, 43, 36, 0.36);
  backdrop-filter: blur(2px);
  color-scheme: light;
  color: ${INK};
  font-family: 'Noto Sans KR', 'Nanum Gothic', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-size: 14px;
  font-weight: 400;
  line-height: 1.5;
  letter-spacing: normal;
  text-align: left;
  animation: tessvm-chart-in 0.18s steps(3, end);
}

.tessvm-chart[hidden] { display: none !important; }
.tessvm-chart * { box-sizing: border-box; }

@keyframes tessvm-chart-in { from { opacity: 0; } to { opacity: 1; } }

@keyframes tessvm-chart-rise {
  from { opacity: 0; translate: 0 10px; rotate: -1.5deg; }
  to { opacity: 1; translate: none; rotate: none; }
}

.tessvm-chart .tessvm-chart-modal {
  flex: none;
  display: flex;
  flex-direction: column;
  width: ${MODAL_WIDTH}px;
  margin: 0;
  padding: 18px 22px 0;
  overflow: hidden;
  background: ${PAPER};
  border-radius: 24px 18px 26px 20px;
  box-shadow: 0 18px 40px rgba(30, 43, 36, 0.26);
  transform: scale(var(--tessvm-modal-scale));
  animation: tessvm-chart-rise 0.26s steps(4, end);
}

.tessvm-chart .tessvm-chart-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 40px;
}

/* A pen icon on a highlighter blob, as on the runner's other cards. */
.tessvm-chart .tessvm-chart-head::before {
  content: '';
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 46% 54% 50% 50% / 55% 45% 55% 45%;
  background: ${ICON.chart} center / 40px 40px no-repeat, rgba(22, 215, 153, 0.45);
}

.tessvm-chart .is-table .tessvm-chart-head::before { background-image: ${ICON.table}; }

.tessvm-chart .tessvm-chart-name {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: ${INK};
  font-size: 18px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.35;
}

.tessvm-chart button.tessvm-chart-close {
  flex: none;
  width: 36px;
  height: 36px;
  margin: 0 -6px 0 0;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: ${ICON.close} center / 22px 22px no-repeat;
  cursor: pointer;
  transition: transform 0.1s;
}

.tessvm-chart button.tessvm-chart-close:hover { background-color: rgba(22, 215, 153, 0.35); }
.tessvm-chart button.tessvm-chart-close:active { transform: scale(0.92) rotate(-6deg); }

.tessvm-chart button:focus-visible,
.tessvm-chart select:focus-visible {
  outline: 2px solid #3e6b57;
  outline-offset: 2px;
}

.tessvm-chart .tessvm-chart-body {
  flex: none;
  position: relative;
  height: 468px;
  margin: 14px 0 0;
  overflow: hidden;
}

.tessvm-chart select.tessvm-chart-pick {
  display: block;
  width: 400px;
  max-width: 100%;
  height: 40px;
  margin: 0;
  padding: 0 38px 0 14px;
  color: ${INK};
  font: 700 14px/40px 'Noto Sans KR', 'Nanum Gothic', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  letter-spacing: normal;
  background: #f0eee4 ${ICON.chevron} right 12px center / 16px 16px no-repeat;
  border: 0;
  border-radius: 12px 9px 13px 10px;
  appearance: none;
  cursor: pointer;
}

.tessvm-chart select.tessvm-chart-pick:hover { background-color: #e8e5d8; }

.tessvm-chart .tessvm-chart-axis {
  margin: 0;
  padding: 12px 0 18px 4px;
  font-size: 13px;
  line-height: 18px;
  color: #5e6b62;
}

.tessvm-chart .tessvm-chart-axis b { font-weight: 800; padding-right: 6px; color: ${INK}; }

.tessvm-chart .tessvm-chart-axis span { padding-right: 12px; }

.tessvm-chart .tessvm-chart-axis span:not(:last-child)::after {
  content: '';
  display: inline-block;
  width: 2px;
  height: 13px;
  margin-left: 12px;
  vertical-align: -2px;
  border-radius: 2px;
  background: #b9bfae;
  rotate: 8deg;
}

.tessvm-chart .tessvm-chart-legend {
  margin: 0 0 18px;
  padding: 0;
  list-style: none;
  text-align: center;
}

.tessvm-chart .tessvm-chart-legend[hidden] { display: none !important; }

.tessvm-chart .tessvm-chart-legend li {
  display: inline-flex;
  align-items: center;
  margin: 6px 9px 0;
  color: ${INK};
  font-size: 13px;
  font-weight: 700;
  line-height: 17px;
}

.tessvm-chart .tessvm-chart-legend i,
.tessvm-chart .tessvm-chart-side li i {
  flex: none;
  display: inline-block;
  width: 14px;
  height: 14px;
  margin-right: 6px;
  border-radius: 46% 54% 42% 58% / 52% 44% 56% 48%;
}

.tessvm-chart .tessvm-chart-area {
  position: relative;
  margin-top: 12px;
}

.tessvm-chart .tessvm-chart-plot { display: block; overflow: visible; }
.tessvm-chart .tessvm-chart-plot[hidden] { display: none !important; }

.tessvm-chart .tessvm-chart-plot text {
  fill: #5e6b62;
  font-size: 11px;
  font-weight: 600;
  font-family: 'Noto Sans KR', 'Nanum Gothic', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
}

.tessvm-chart .tessvm-chart-empty {
  display: grid;
  place-items: center;
  height: 275px;
  color: #5e6b62;
  font-size: 14px;
  font-weight: 700;
}

.tessvm-chart .tessvm-chart-empty[hidden] { display: none !important; }

.tessvm-chart .tessvm-chart-side {
  position: absolute;
  top: 16px;
  right: 4px;
  width: 212px;
  height: 428px;
  overflow: hidden;
  background: #f0eee4;
  border-radius: 16px 12px 18px 13px;
}

.tessvm-chart .tessvm-chart-side[hidden] { display: none !important; }

.tessvm-chart .tessvm-chart-side strong {
  display: block;
  height: 50px;
  padding: 0 18px;
  color: ${INK};
  font-size: 14px;
  font-weight: 800;
  line-height: 50px;
  background: ${ICON.rule} left 12px bottom / calc(100% - 24px) 6px no-repeat;
}

.tessvm-chart .tessvm-chart-side strong em {
  font-style: normal;
  font-weight: 700;
  padding-right: 10px;
  color: #5e6b62;
}

.tessvm-chart .tessvm-chart-side ul {
  height: 378px;
  margin: 0;
  padding: 2px 12px 18px 18px;
  overflow-y: auto;
  list-style: none;
}

.tessvm-chart .tessvm-chart-side li {
  display: flex;
  align-items: center;
  margin-top: 12px;
  color: ${INK};
  font-size: 12px;
  font-weight: 700;
  line-height: 14px;
}

.tessvm-chart .tessvm-chart-side li span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

.tessvm-chart .tessvm-chart-sheet {
  position: relative;
  width: 100%;
  height: ${SHEET_HEIGHT}px;
  margin: 18px 0 0;
  overflow: auto;
  overscroll-behavior: contain;
  background: #fff;
  border-radius: 12px 9px 13px 10px;
  box-shadow: inset 0 0 0 1px #e4e1d4;
}

.tessvm-chart .tessvm-chart-sheet[hidden] { display: none !important; }

.tessvm-chart table.tessvm-sheet {
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  color: ${INK};
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
}

.tessvm-chart .tessvm-sheet th,
.tessvm-chart .tessvm-sheet td {
  width: 90px;
  min-width: 90px;
  max-width: 90px;
  height: ${ROW_HEIGHT}px;
  padding: 7px 8px 5px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  background: #fff;
  border-right: 1px solid #ebe8dc;
  border-bottom: 1px solid #ebe8dc;
  font-weight: 500;
  text-align: left;
}

.tessvm-chart .tessvm-sheet thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: #f0eee4;
  color: #5e6b62;
  font-weight: 700;
  text-align: center;
}

.tessvm-chart .tessvm-sheet th.tessvm-sheet-index {
  position: sticky;
  left: 0;
  z-index: 1;
  width: 52px;
  min-width: 52px;
  max-width: 52px;
  background: #f0eee4;
  color: #5e6b62;
  font-weight: 700;
  text-align: center;
}

.tessvm-chart .tessvm-sheet thead th.tessvm-sheet-index { z-index: 2; }

/* The field names carry a highlighter, like the chosen line of the menu. */
.tessvm-chart .tessvm-sheet tr.tessvm-sheet-fields td {
  font-weight: 800;
  background: linear-gradient(transparent 18%, rgba(22, 215, 153, 0.22) 18%, rgba(22, 215, 153, 0.22) 86%, transparent 86%) #fff;
}

.tessvm-chart .tessvm-sheet tr.tessvm-sheet-gap td { padding: 0; border: 0; background: none; }

.tessvm-chart .tessvm-chart-foot[hidden] { display: none !important; }

.tessvm-chart .tessvm-chart-foot {
  flex: none;
  display: flex;
  justify-content: center;
  gap: 8px;
  margin: 0 -22px;
  padding: 10px 22px 12px;
  background: ${ICON.rule} center top / calc(100% - 44px) 6px no-repeat;
}

.tessvm-chart button.tessvm-chart-stop,
.tessvm-chart button.tessvm-chart-pause {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  margin: 0;
  padding: 7px 14px 7px 10px;
  color: ${INK};
  font: 700 14px/1.4 'Noto Sans KR', 'Nanum Gothic', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  letter-spacing: normal;
  border: 0;
  border-radius: 4px 3px 4px 3px;
  background: none;
  cursor: pointer;
  transition: transform 0.1s;
}

.tessvm-chart button.tessvm-chart-stop::before,
.tessvm-chart button.tessvm-chart-pause::before {
  content: '';
  flex: none;
  width: 18px;
  height: 18px;
  background: ${ICON.stop} center / 18px 18px no-repeat;
}

.tessvm-chart button.tessvm-chart-pause::before { background-image: ${ICON.pause}; }
.tessvm-chart button.tessvm-chart-pause.is-paused::before { background-image: ${ICON.start}; }

.tessvm-chart button.tessvm-chart-stop:hover,
.tessvm-chart button.tessvm-chart-pause:hover {
  background: linear-gradient(transparent 14%, rgba(22, 215, 153, 0.42) 14%, rgba(22, 215, 153, 0.42) 88%, transparent 88%);
}

.tessvm-chart button.tessvm-chart-stop:active,
.tessvm-chart button.tessvm-chart-pause:active { transform: scale(0.95) rotate(-2deg); }

@media (prefers-reduced-motion: reduce) {
  .tessvm-chart,
  .tessvm-chart .tessvm-chart-modal { animation: none; }
}
`;

/** Run controls the popup footer drives. */
export interface WindowControls {
  /** `Entry.engine.toggleStop`. */
  stop(): void;
  /** `Entry.engine.togglePause`. */
  togglePause(): void;
  paused(): boolean;
}

export interface ChartWindow {
  /** Shows one chart of a table; numbered from 0 like Entry. */
  show(table: TableLike, chart: number): void;
  /** Shows a table's sheet; the dropdown lists `tables`. */
  showTable(table: TableLike, tables?: TableLike[]): void;
  hide(): void;
  /** Redraws if the table changed while open. */
  sync(): void;
  dispose(): void;
}

function node<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  parent.appendChild(element);
  return element;
}

/** One plot shape; values are our numbers or colours. */
function shape(tag: string, attributes: Record<string, string | number>): SVGElement {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value));
  }
  return element;
}

/** Native tooltip on a mark; work text goes in as text. */
function tip(element: SVGElement, text: string): SVGElement {
  const title = document.createElementNS(SVG_NS, 'title');
  title.textContent = text;
  element.appendChild(title);
  return element;
}

/** SVG has no `hidden` property, so the attribute is toggled; CSS hides it. */
function reveal(element: SVGElement, shown: boolean): void {
  if (shown) {
    element.removeAttribute('hidden');
  } else {
    element.setAttribute('hidden', '');
  }
}

/** Coordinates to two decimals: same picture, shorter attributes. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Tick spacing of 1, 2 or 5 times a power of ten, giving the tick count closest to `count`. */
export function tickStep(span: number, count: number): number {
  const rough = Math.abs(span) / Math.max(count, 1);
  if (!Number.isFinite(rough) || rough <= 0) {
    return 1;
  }
  const power = 10 ** Math.floor(Math.log10(rough));
  let best = power;
  for (const step of [power, 2 * power, 5 * power, 10 * power]) {
    if (Math.abs(Math.log(rough / step)) < Math.abs(Math.log(rough / best))) {
      best = step;
    }
  }
  return best;
}

/** Tick label, trimmed to few decimals. */
export function tickLabel(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** Spreadsheet column name: A … Z, AA, AB … */
export function columnName(index: number): string {
  let name = '';
  for (let at = index + 1; at > 0; at = Math.floor((at - 1) / 26)) {
    name = String.fromCharCode(65 + ((at - 1) % 26)) + name;
  }
  return name;
}

/** Series the chart uses; without series, the y column is the one series. */
function seriesOf(chart: ChartLike): number[] {
  if (chart.categoryIndexes.length) {
    return chart.categoryIndexes;
  }
  return chart.yIndex >= 0 ? [chart.yIndex] : [];
}

/** `getPieChart`: values summed per x label, largest first. */
export function pieSlices(table: TableLike, xIndex: number, column: number): Array<[string, number]> {
  const sums = new Map<string, number>();
  for (const row of table.rows) {
    const key = String(row[xIndex] ?? '');
    sums.set(key, (sums.get(key) ?? 0) + (Number(row[column] ?? 0) || 0));
  }
  return [...sums].sort((a, b) => b[1] - a[1]);
}

/** Fits the fixed-size popup into small viewports. */
function fitScale(): number {
  const width = typeof innerWidth === 'number' && innerWidth > 0 ? innerWidth : MODAL_WIDTH;
  const height = typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : MODAL_HEIGHT;
  return Math.min(1, (width - 16) / MODAL_WIDTH, (height - 16) / MODAL_HEIGHT);
}

/**
 * Mounts the table/chart popup for the runner whose stage is `stage`. It covers the viewport like
 * Entry's, inside the fullscreen element when there is one. Close only calls `onClose`.
 */
export function mountChartWindow(
  stage: HTMLElement,
  onClose: () => void,
  controls: WindowControls | null = null,
): ChartWindow {
  const root = document.createElement('div');
  root.className = 'tessvm-chart';
  root.hidden = true;
  const modal = node(root, 'div', 'tessvm-chart-modal');
  modal.setAttribute('role', 'dialog');
  const head = node(modal, 'div', 'tessvm-chart-head');
  const name = node(head, 'div', 'tessvm-chart-name');
  const close = node(head, 'button', 'tessvm-chart-close');
  close.type = 'button';
  close.title = TEXT.close;
  close.setAttribute('aria-label', TEXT.close);
  const body = node(modal, 'div', 'tessvm-chart-body');
  const pick = node(body, 'select', 'tessvm-chart-pick');
  const axis = node(body, 'div', 'tessvm-chart-axis');
  const legend = node(body, 'ul', 'tessvm-chart-legend');
  const area = node(body, 'div', 'tessvm-chart-area');
  const plot = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  plot.setAttribute('class', 'tessvm-chart-plot');
  area.appendChild(plot);
  const empty = node(area, 'div', 'tessvm-chart-empty');
  empty.hidden = true;
  const side = node(body, 'div', 'tessvm-chart-side');
  side.hidden = true;
  const sideHead = node(side, 'strong', '');
  const sideList = node(side, 'ul', '');
  const sheet = node(body, 'div', 'tessvm-chart-sheet');
  sheet.hidden = true;
  const grid = node(sheet, 'table', 'tessvm-sheet');
  const gridHead = node(grid, 'thead', '');
  const gridBody = node(grid, 'tbody', '');
  const foot = node(modal, 'div', 'tessvm-chart-foot');
  const stopButton = node(foot, 'button', 'tessvm-chart-stop');
  stopButton.type = 'button';
  stopButton.textContent = TEXT.stop;
  const pauseButton = node(foot, 'button', 'tessvm-chart-pause');
  pauseButton.type = 'button';
  foot.hidden = !controls;
  stage.appendChild(root);

  let mode: 'chart' | 'table' = 'chart';
  let table: TableLike | null = null;
  let tables: TableLike[] = [];
  let at = 0;
  /** State of the table last drawn; a change triggers a redraw. */
  let drawn = '';
  /** Sheet rows currently drawn, as `first:last`. */
  let sheetRange = '';

  /** Inside the fullscreen element when there is one, so the popup stays visible. */
  const place = () => {
    const full = typeof document.fullscreenElement !== 'undefined' ? document.fullscreenElement : null;
    const host = (full as HTMLElement | null) ?? document.body ?? stage;
    if (root.parentNode !== host) host.appendChild(root);
    root.style.setProperty('--tessvm-modal-scale', String(fitScale()));
  };
  const onViewport = () => {
    if (!root.hidden) place();
  };
  if (typeof addEventListener === 'function') addEventListener('resize', onViewport);
  document.addEventListener('fullscreenchange', onViewport);

  close.addEventListener('click', (event) => {
    event.preventDefault();
    onClose();
  });
  stopButton.addEventListener('click', () => {
    controls?.stop();
    onClose();
  });
  pauseButton.addEventListener('click', () => {
    controls?.togglePause();
    showPaused();
  });
  pick.addEventListener('change', () => {
    at = Number(pick.value) || 0;
    if (mode === 'table') {
      table = tables[at] ?? table;
    }
    draw();
  });
  // Events on the window belong to it; like Entry's modal, the stage behind gets no press.
  const swallow = (event: Event) => event.stopPropagation();
  const SWALLOWED = ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'click', 'wheel', 'touchstart', 'touchend'];
  for (const type of SWALLOWED) {
    root.addEventListener(type, swallow);
  }
  sheet.addEventListener('scroll', () => drawRows(false));

  function showPaused(): void {
    const label = controls?.paused() ? TEXT.restart : TEXT.pause;
    if (pauseButton.textContent !== label) {
      pauseButton.textContent = label;
      pauseButton.classList.toggle('is-paused', label === TEXT.restart);
    }
  }

  /** Fingerprint of the table contents. */
  const mark = (): string =>
    `${mode}/${at}/${table?.revision ?? 0}/${table?.rows.length ?? 0}/${table?.fields.length ?? 0}`;

  function options(labels: string[]): void {
    pick.replaceChildren();
    labels.forEach((label, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = label;
      pick.appendChild(option);
    });
    pick.value = String(at);
  }

  function draw(): void {
    if (!table) {
      return;
    }
    drawn = mark();
    const charting = mode === 'chart';
    name.textContent = charting ? TEXT.chart : TEXT.table;
    modal.classList.toggle('is-table', !charting);
    axis.hidden = !charting;
    area.hidden = !charting;
    sheet.hidden = charting;
    if (!charting) {
      legend.hidden = true;
      side.hidden = true;
      sheetRange = '';
      drawSheetHead();
      drawRows(true);
      return;
    }
    const spec = table.charts?.[at] ?? null;
    if (spec) drawChart(table, spec);
  }

  // --- Table sheet ----------------------------------------------------------

  function drawSheetHead(): void {
    const columns = table?.fields.length ?? 0;
    const row = document.createElement('tr');
    const corner = document.createElement('th');
    corner.className = 'tessvm-sheet-index';
    row.appendChild(corner);
    for (let column = 0; column < columns; column += 1) {
      const cell = document.createElement('th');
      cell.textContent = columnName(column);
      row.appendChild(cell);
    }
    gridHead.replaceChildren(row);
  }

  /** Draws only the rows in view; the field row is sheet row 1. */
  function drawRows(force: boolean): void {
    if (!table || sheet.hidden) {
      return;
    }
    const total = table.rows.length + 1;
    const view = sheet.clientHeight || SHEET_HEIGHT;
    const first = Math.max(0, Math.floor(sheet.scrollTop / ROW_HEIGHT) - ROW_SLACK);
    const last = Math.min(total, Math.ceil((sheet.scrollTop + view) / ROW_HEIGHT) + ROW_SLACK);
    const range = `${first}:${last}`;
    if (!force && range === sheetRange) {
      return;
    }
    sheetRange = range;
    const columns = table.fields.length;
    const rows: HTMLTableRowElement[] = [];
    const gap = (height: number) => {
      const spacer = document.createElement('tr');
      spacer.className = 'tessvm-sheet-gap';
      const cell = document.createElement('td');
      cell.colSpan = columns + 1;
      cell.style.height = `${height}px`;
      spacer.appendChild(cell);
      return spacer;
    };
    if (first > 0) rows.push(gap(first * ROW_HEIGHT));
    for (let index = first; index < last; index += 1) {
      const cells = index === 0 ? table.fields : (table.rows[index - 1] ?? []);
      const row = document.createElement('tr');
      if (index === 0) row.className = 'tessvm-sheet-fields';
      const number = document.createElement('th');
      number.className = 'tessvm-sheet-index';
      number.textContent = String(index + 1);
      row.appendChild(number);
      for (let column = 0; column < columns; column += 1) {
        const cell = document.createElement('td');
        cell.textContent = String(cells[column] ?? '');
        row.appendChild(cell);
      }
      rows.push(row);
    }
    if (last < total) rows.push(gap((total - last) * ROW_HEIGHT));
    gridBody.replaceChildren(...rows);
  }

  // --- Charts ---------------------------------------------------------------

  function fillLegend(labels: string[]): void {
    legend.replaceChildren();
    labels.forEach((label, index) => {
      const item = document.createElement('li');
      const chip = document.createElement('i');
      chip.style.background = COLORS[index % COLORS.length]!;
      item.append(chip, document.createTextNode(label));
      legend.appendChild(item);
    });
    legend.hidden = labels.length === 0;
  }

  function summary(parts: Array<[string, string]>): void {
    axis.replaceChildren();
    for (const [label, value] of parts) {
      const part = document.createElement('span');
      const bold = document.createElement('b');
      bold.textContent = label;
      part.append(bold, document.createTextNode(value));
      axis.appendChild(part);
    }
  }

  function drawChart(source: TableLike, spec: ChartLike): void {
    const field = (index: number) => String(source.fields[index] ?? '');
    const series = seriesOf(spec);
    const pie = spec.type === 'pie';

    // `ModalChart` summary: axis names, then the series as "first 외 N건".
    const parts: Array<[string, string]> = [[pie ? TEXT.column : TEXT.xAxis, field(spec.xIndex)]];
    if (!pie && spec.yIndex >= 0) parts.push([TEXT.yAxis, field(spec.yIndex)]);
    if (spec.categoryIndexes.length) {
      const rest = spec.categoryIndexes.length > 1 ? ` 외 ${spec.categoryIndexes.length - 1}건` : '';
      parts.push([TEXT.legend, `${field(spec.categoryIndexes[0]!)}${rest}`]);
    }
    summary(parts);

    plot.replaceChildren();
    const drawable = series.length > 0 && source.rows.length > 0 && spec.xIndex >= 0;
    reveal(plot, drawable);
    empty.hidden = drawable;
    side.hidden = !(pie && drawable);
    if (!drawable) {
      fillLegend([]);
      empty.textContent = TEXT.unable;
      return;
    }
    if (pie) {
      fillLegend([]);
      drawPie(source, spec, series[0]!);
      return;
    }
    // Legend by series column; a grouped chart (`yIndex` set) lists the group values.
    const labels = spec.type === 'scatter'
      ? []
      : spec.yIndex === -1
        ? series.map((column) => field(column))
        : [...new Set(source.rows.map((row) => String(row[series[0]!] ?? '')))];
    fillLegend(labels);
    drawAxisChart(source, spec, series);
  }

  /** Bar, line and scatter charts with billboard's axis layout. */
  function drawAxisChart(source: TableLike, spec: ChartLike, series: number[]): void {
    const { width, height } = PLOT_SIZE.axis;
    plot.setAttribute('width', String(width));
    plot.setAttribute('height', String(height));
    plot.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const numbers = (index: number) => source.rows.map((row) => Number(row[index] ?? 0) || 0);
    const columns = series.map((column) => numbers(column));
    const names = series.map((column) => String(source.fields[column] ?? ''));
    const xText = (row: number) => String(source.rows[row]?.[spec.xIndex] ?? '');
    const say = (index: number, row: number, value: number) =>
      `${xText(row)} · ${names[index]}: ${tickLabel(value)}`;
    const bar = spec.type === 'bar';
    const scatter = spec.type === 'scatter';
    // A loop, not `Math.max(...values)`: a long table passes the argument limit.
    let most = -Infinity;
    let least = Infinity;
    for (const column of columns) {
      for (const value of column) {
        if (value > most) most = value;
        if (value < least) least = value;
      }
    }
    if (bar) {
      least = Math.min(least, 0);
      most = Math.max(most, 0);
    }
    const spread = most - least || Math.abs(most) || 1;
    const high = most + spread * 0.1;
    const low = bar && least >= 0 ? 0 : least - spread * 0.1;
    const step = tickStep(high - low, TICKS);

    const marks: number[] = [];
    for (let value = Math.ceil(low / step) * step; value <= high + 1e-9; value += step) {
      marks.push(value);
    }
    const widest = marks.reduce((max, value) => Math.max(max, tickLabel(value).length), 1);
    const pad = { left: Math.max(40, 14 + widest * 6.5), right: 2, top: 5, bottom: 30 };
    const plotWidth = width - pad.left - pad.right;
    const plotHeight = height - pad.top - pad.bottom;
    const atY = (value: number) => pad.top + plotHeight - ((value - low) / (high - low)) * plotHeight;
    const bottom = pad.top + plotHeight;

    // y axis with outward ticks.
    plot.appendChild(shape('line', { x1: pad.left, y1: pad.top, x2: pad.left, y2: bottom, stroke: RULE, 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
    for (const value of marks) {
      const y = round(atY(value));
      if (y < bottom - 0.5) {
        plot.appendChild(shape('line', { x1: pad.left, y1: y, x2: pad.left + plotWidth, y2: y, stroke: GRID, 'stroke-width': 1 }));
      }
      plot.appendChild(shape('line', { x1: pad.left - 6, y1: y, x2: pad.left, y2: y, stroke: RULE, 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
      const label = shape('text', { x: round(pad.left - 9), y, 'text-anchor': 'end', 'dominant-baseline': 'central' });
      label.textContent = tickLabel(value);
      plot.appendChild(label);
    }
    // x axis.
    plot.appendChild(shape('line', { x1: pad.left, y1: bottom, x2: pad.left + plotWidth, y2: bottom, stroke: RULE, 'stroke-width': 1.5, 'stroke-linecap': 'round' }));

    const rows = source.rows.length;
    const write = (x: number, text: string) => {
      const label = shape('text', { x: round(x), y: round(bottom + 15), 'text-anchor': 'middle' });
      label.textContent = text;
      plot.appendChild(label);
    };

    if (scatter) {
      const xs = numbers(spec.xIndex);
      let lowX = Infinity;
      let highX = -Infinity;
      for (const value of xs) {
        if (value < lowX) lowX = value;
        if (value > highX) highX = value;
      }
      const spanX = highX - lowX || Math.abs(highX) || 1;
      lowX -= spanX * 0.05;
      highX += spanX * 0.05;
      const atX = (value: number) => pad.left + ((value - lowX) / (highX - lowX)) * plotWidth;
      const across = tickStep(highX - lowX, 8);
      for (let value = Math.ceil(lowX / across) * across; value <= highX + 1e-9; value += across) {
        const x = round(atX(value));
        plot.appendChild(shape('line', { x1: x, y1: bottom, x2: x, y2: bottom + 6, stroke: RULE, 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
        write(x, tickLabel(value));
      }
      columns.forEach((column, index) => {
        const color = COLORS[index % COLORS.length]!;
        column.forEach((value, row) => {
          plot.appendChild(tip(shape('circle', {
            cx: round(atX(xs[row]!)), cy: round(atY(value)), r: 4, fill: color, stroke: PAPER, 'stroke-width': 2,
          }), say(index, row, value)));
        });
      });
      return;
    }

    // Category axis: one slot per row, ticks on slot edges, labels at slot centres.
    const slot = plotWidth / Math.max(rows, 1);
    const centre = (row: number) => pad.left + slot * row + slot / 2;
    const every = Math.max(1, Math.ceil((rows * LABEL_ROOM) / plotWidth));
    for (let edge = 0; edge <= rows; edge += every) {
      const x = round(pad.left + slot * edge);
      plot.appendChild(shape('line', { x1: x, y1: bottom, x2: x, y2: bottom + 6, stroke: RULE, 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
    }
    source.rows.forEach((row, index) => {
      if (index % every === 0) write(centre(index), String(row[spec.xIndex] ?? ''));
    });

    if (bar) {
      // billboard's bar width ratio 0.6, split side by side per series with a paper gap.
      const group = slot * 0.6;
      const barWidth = Math.max(1, group / series.length);
      const gap = barWidth > 6 ? 2 : 0;
      const base = atY(Math.max(low, 0));
      columns.forEach((column, index) => {
        const color = COLORS[index % COLORS.length]!;
        column.forEach((value, row) => {
          const top = atY(value);
          const width = Math.max(1, barWidth - gap);
          plot.appendChild(tip(shape('rect', {
            x: round(centre(row) - group / 2 + barWidth * index + gap / 2),
            y: round(Math.min(base, top)),
            width: round(width),
            height: round(Math.abs(base - top)),
            rx: Math.min(4, round(width / 4)),
            fill: color,
          }), say(index, row, value)));
        });
      });
      return;
    }
    columns.forEach((column, index) => {
      const color = COLORS[index % COLORS.length]!;
      const points = column.map((value, row) => `${round(centre(row))},${round(atY(value))}`).join(' ');
      plot.appendChild(shape('polyline', {
        points, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
      if (rows <= DOT_LIMIT) {
        column.forEach((value, row) => {
          plot.appendChild(tip(shape('circle', {
            cx: round(centre(row)), cy: round(atY(value)), r: 4, fill: color, stroke: PAPER, 'stroke-width': 2,
          }), say(index, row, value)));
        });
      }
    });
  }

  /** Pie chart: slices per x label, largest first, legend in the side box. */
  function drawPie(source: TableLike, spec: ChartLike, column: number): void {
    const { width, height } = PLOT_SIZE.pie;
    plot.setAttribute('width', String(width));
    plot.setAttribute('height', String(height));
    plot.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const slices = pieSlices(source, spec.xIndex, column).filter(([, value]) => value > 0);
    const total = slices.reduce((sum, [, value]) => sum + value, 0);

    const em = document.createElement('em');
    em.textContent = TEXT.total;
    sideHead.replaceChildren(em, document.createTextNode(tickLabel(total)));
    sideList.replaceChildren(...slices.map(([label], index) => {
      const item = document.createElement('li');
      const chip = document.createElement('i');
      chip.style.background = COLORS[index % COLORS.length]!;
      const text = document.createElement('span');
      text.textContent = label;
      item.append(chip, text);
      return item;
    }));
    if (total <= 0) {
      reveal(plot, false);
      empty.hidden = false;
      empty.textContent = TEXT.unable;
      return;
    }

    const radius = Math.min(width, height) / 2 - 15;
    const centreX = width / 2;
    const centreY = height / 2;
    let from = -Math.PI / 2;
    slices.forEach(([label, value], index) => {
      const sweep = (value / total) * Math.PI * 2;
      const color = COLORS[index % COLORS.length]!;
      const text = `${label}: ${tickLabel(value)}`;
      if (sweep >= Math.PI * 2 - 1e-6) {
        plot.appendChild(tip(shape('circle', { cx: round(centreX), cy: round(centreY), r: round(radius), fill: color }), text));
      } else {
        const to = from + sweep;
        plot.appendChild(tip(shape('path', {
          d: `M ${round(centreX)} ${round(centreY)}`
            + ` L ${round(centreX + Math.cos(from) * radius)} ${round(centreY + Math.sin(from) * radius)}`
            + ` A ${round(radius)} ${round(radius)} 0 ${sweep > Math.PI ? 1 : 0} 1`
            + ` ${round(centreX + Math.cos(to) * radius)} ${round(centreY + Math.sin(to) * radius)} Z`,
          fill: color, stroke: PAPER, 'stroke-width': 2, 'stroke-linejoin': 'round',
        }), text));
      }
      from += sweep;
    });
  }

  function open(): void {
    root.hidden = false;
    place();
    showPaused();
    draw();
  }

  return {
    show(next: TableLike, chart: number): void {
      const charts = next.charts ?? [];
      mode = 'chart';
      table = next;
      at = Math.max(0, Math.min(charts.length - 1, Math.floor(chart) || 0));
      pick.title = TEXT.pickChart;
      pick.setAttribute('aria-label', TEXT.pickChart);
      options(charts.map((spec) => spec.title));
      open();
    },
    showTable(next: TableLike, list: TableLike[] = [next]): void {
      mode = 'table';
      tables = list.includes(next) ? list : [next, ...list];
      table = next;
      at = Math.max(0, tables.indexOf(next));
      pick.title = TEXT.pickTable;
      pick.setAttribute('aria-label', TEXT.pickTable);
      options(tables.map((entry) => entry.name));
      sheet.scrollTop = 0;
      open();
    },
    hide(): void {
      root.hidden = true;
      table = null;
      plot.replaceChildren();
      legend.replaceChildren();
      gridHead.replaceChildren();
      gridBody.replaceChildren();
    },
    sync(): void {
      if (root.hidden || !table) {
        return;
      }
      showPaused();
      if (mark() !== drawn) draw();
    },
    dispose(): void {
      if (typeof removeEventListener === 'function') removeEventListener('resize', onViewport);
      document.removeEventListener('fullscreenchange', onViewport);
      for (const type of SWALLOWED) {
        root.removeEventListener(type, swallow);
      }
      root.remove();
    },
  };
}
