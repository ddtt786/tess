/**
 * @fileoverview CLI console output helpers.
 */
import process from 'node:process';
import path from 'node:path';
import {
  S_BAR, S_ERROR, S_STEP_SUBMIT, intro, log, note, outro,
} from '@clack/prompts';
import type { CompileDiagnostic, PhaseTiming } from '@tess/compiler';

/** Whether the terminal supports colour, from environment variables and TTY state. */
const COLORED = (() => {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return true;
  return Boolean(process.stdout.isTTY) && process.env.TERM !== 'dumb';
})();

const wrap = (open: number, close: number) => (text: unknown) => (
  COLORED ? `\u001b[${open}m${text}\u001b[${close}m` : String(text)
);

export const dim = wrap(2, 22);
export const bold = wrap(1, 22);
export const red = wrap(31, 39);
export const yellow = wrap(33, 39);
export const green = wrap(32, 39);
export const cyan = wrap(36, 39);
export const grey = wrap(90, 39);

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/;

/**
 * Visual width of a string in the terminal; wide characters such as Hangul count as 2.
 *
 * @param text - text to measure
 * @returns visual width
 *
 * @example
 * displayWidth("Hello"); // 5
 * displayWidth("안녕하세요"); // 10
 */
export function displayWidth(text: unknown): number {
  let width = 0;
  for (const ch of String(text)) width += WIDE.test(ch) ? 2 : 1;
  return width;
}

const padTo = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - displayWidth(text)));

/**
 * Milliseconds as readable text; seconds from 1 s up.
 *
 * @param ms - milliseconds
 * @returns formatted duration
 *
 * @example
 * duration(500); // "500ms"
 * duration(1500); // "1.5s"
 */
export function duration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

const STEP_LABEL_WIDTH = 18;

/**
 * Prints the header that starts one command.
 *
 * @param command - running command (e.g. "build", "run")
 * @param file - target file path
 *
 * @example
 * begin("build", "examples/tour.tess");
 */
export function begin(command: string, file: string) {
  intro(`${bold(cyan('tess'))} ${command}${file ? ` ${dim(path.basename(file))}` : ''}`);
}

/**
 * Prints one finished step and its time on one line, padded so times align.
 *
 * @param timing - finished step
 *
 * @example
 * step({ label: "파싱", ms: 15 });
 */
export function step({ label, ms }: PhaseTiming) {
  process.stdout.write(`${stepLine(green(S_STEP_SUBMIT), timed(label, ms))}\n`);
}

const FRAMES = ['◒', '◐', '◓', '◑'];
const ANIMATED = COLORED && Boolean(process.stdout.isTTY);

const stepLine = (symbol: string, text: string) => `${grey(S_BAR)}  ${symbol}  ${text}`;
const timed = (label: string, ms: number) => `${padTo(label, STEP_LABEL_WIDTH)} ${dim(duration(ms).padStart(6))}`;

/**
 * Prints an animated status for a long task and returns its controller (`done` / `fail`).
 *
 * @param title - task name
 * @returns status controller
 *
 * @example
 * const task = working("에셋 압축 중");
 * // ...work...
 * task.done("압축 완료");
 */
export function working(title: string) {
  const started = performance.now();
  let frame = 0;
  const paint = () => {
    process.stdout.write(`\r${stepLine(cyan(FRAMES[frame % FRAMES.length]), title)}`);
    frame += 1;
  };
  const spin = ANIMATED ? setInterval(paint, 120) : null;
  if (ANIMATED) paint();

  const finish = (symbol: string, text: string) => {
    if (spin) {
      clearInterval(spin);
      process.stdout.write('\r\u001b[K');
    }
    process.stdout.write(`${stepLine(symbol, text)}\n`);
  };
  return {
    done: (label: string) => finish(green(S_STEP_SUBMIT), timed(label, performance.now() - started)),
    fail: (message: string) => finish(red(S_ERROR), message),
  };
}

export { log, note, outro };

/**
 * One diagnostic as readable text: file:line:column, then the code frame if any.
 *
 * @param label - default file name or label
 * @param item - diagnostic
 * @returns formatted text
 */
function diagnostic(label: string, item: CompileDiagnostic, muted = false): string {
  const where = item.file && item.file !== label ? path.basename(item.file) : label;
  const paint = muted ? grey : cyan;
  const head = `${paint(`${where}:${item.line}:${item.column}`)}  ${muted ? dim(item.message) : item.message}`;
  return item.detail ? `${head}\n${dim(item.detail)}` : head;
}

const MAX_SHOWN = 8;

/** Colour and style per diagnostic level; notes are dimmed apart from warnings. */
const REPORT_STYLES = {
  '에러': { paint: red, muted: false, write: (text: string) => log.error(text) },
  '경고': { paint: yellow, muted: false, write: (text: string) => log.warn(text) },
  '주의': {
    paint: grey,
    muted: true,
    write: (text: string) => log.message(text, { symbol: dim('·') }),
  },
} as const;

export type ReportKind = keyof typeof REPORT_STYLES;

/**
 * Prints errors, warnings or notes as a group, summarising the count past the limit.
 *
 * @param label - file name or label
 * @param diagnostics - diagnostics
 * @param kind - '에러', '경고' or '주의'
 *
 * @example
 * report("main.tess", errors, "에러");
 */
export function report(label: string, diagnostics: CompileDiagnostic[], kind: ReportKind) {
  if (diagnostics.length === 0) return;

  const style = REPORT_STYLES[kind];
  const shown = diagnostics.slice(0, MAX_SHOWN);
  const lines = [
    style.paint(`${kind} ${diagnostics.length}개`),
    ...shown.map((item) => diagnostic(label, item, style.muted)),
  ];
  if (diagnostics.length > shown.length) {
    lines.push(dim(`… 외 ${diagnostics.length - shown.length}개`));
  }
  style.write(lines.join('\n'));
}

/**
 * Name/value rows with names padded to the widest.
 *
 * @param rows - name and value pairs
 * @returns aligned lines
 *
 * @example
 * console.log(details([
 *   ["장면 1", "오브젝트 4"],
 *   ["오브젝트 32", "변수 2"]
 * ]));
 */
export function details(rows: Array<[string, string]>): string {
  const width = Math.max(...rows.map(([name]) => displayWidth(name)));
  return rows.map(([name, value]) => `${dim(padTo(name, width))}  ${value}`).join('\n');
}
