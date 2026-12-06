import { BUILTIN_NAMES } from '@tess/core';
import { UNUSABLE_AS_NAME } from '@tess/parser';
import type { DecompileContext, ResourceInfo } from './types.ts';

/**
 * Identifier start: any Unicode letter or `_`.
 *
 * @example
 * IDENT_START.test('가'); // true
 * IDENT_START.test('1'); // false
 */
const IDENT_START = /[\p{L}_]/u;
// Matches the lexer: only ASCII digits, so `¼`/`²` become `_`.
const IDENT_PART = /[\p{L}0-9_]/u;

/**
 * Turns any string into a safe Tess identifier, numbering duplicates within `usedNames`.
 *
 * @param raw - source string
 * @param usedNames - identifiers already taken
 * @param fallback - prefix used when no valid character remains
 * @returns safe identifier
 *
 * @example
 * const used = new Set(['my_var']);
 * safeIdentifier('my var!', used, 'var'); // "my_var_2"
 * safeIdentifier('123', used, 'var'); // "var_123"
 */
export function safeIdentifier(raw: unknown, usedNames: Set<string>, fallback = 'item'): string {
  let cleaned = '';
  for (const ch of String(raw ?? '')) cleaned += IDENT_PART.test(ch) ? ch : '_';
  cleaned = cleaned.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!cleaned || !IDENT_START.test(cleaned[0]!)) cleaned = `${fallback}${cleaned ? `_${cleaned}` : ''}`;
  cleaned = cleaned.slice(0, 40) || fallback;
  // Keywords and builtin names get a `_` suffix; a builtin name would shadow the builtin.
  if (UNUSABLE_AS_NAME.has(cleaned) || BUILTIN_NAMES.has(cleaned)) cleaned = `${cleaned}_`;

  let candidate = cleaned;
  let n = 2;
  while (usedNames.has(candidate)) {
    candidate = `${cleaned}_${n}`;
    n += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

/** A value written as a bare name: non-name characters become `_`. */
export function tessToken(value: unknown): string {
  return String(value ?? '').replace(/[^\p{L}0-9_]/gu, '_') || '_';
}

/**
 * The characters that end a line for the lexer. A string literal may hold none
 * of them and a `#` comment stops at the first one, so both escape all four —
 * `\u2028`/`\u2029` included, which entry names are free to carry.
 */
const LINE_BREAK = /[\n\r\u2028\u2029]/g;

const STRING_ESCAPE: Record<string, string> = {
  '\n': '\\n',
  '\r': '\\r',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
};

/** Tess string literal with quotes, backslashes and line breaks escaped. */
export function tessString(value: unknown): string {
  const escaped = String(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\t', '\\t')
    .replace(LINE_BREAK, (char) => STRING_ESCAPE[char]!);
  return `"${escaped}"`;
}

/**
 * One `# …` line. The text is the work's own, so a line break inside it would
 * end the comment and leave the rest standing as Tess code.
 */
export function tessComment(text: unknown): string {
  return `# ${String(text).replace(LINE_BREAK, ' ')}`.trimEnd();
}

/** The same, for text that is meant to keep its own lines. */
export function tessCommentLines(text: unknown): string[] {
  return String(text).split(LINE_BREAK).map((line) => tessComment(line));
}

/**
 * The ` as "..."` clause that carries an Entry name the identifier cannot spell.
 * Without it a renamed resource breaks every runtime lookup by name.
 */
export function displayNamePart(identifier: string, entryName: unknown): string {
  const name = String(entryName ?? '');
  return name && name !== identifier ? ` as ${tessString(name)}` : '';
}

/** Text Tess reads as a number (`digit+ ("." digit+)?`); no exponent, sign or leading zero. */
const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/;

/** Rewrites exponent notation as the plain decimal Tess can lex. */
function expandExponent(text: string): string {
  const parts = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
  if (!parts) return text;
  const [, sign, whole, fraction = '', exponent] = parts;
  const digits = whole! + fraction;
  const point = whole!.length + Number(exponent);
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** A number in a form Tess source can hold. */
export function tessNumber(value: unknown): string {
  if (!Number.isFinite(value)) return '0';
  return expandExponent(String(value));
}

/**
 * Whether the text survives rewriting as a number unchanged ("1.0", "01", " 1" do not).
 * Entry's `number` and `text` blocks both return their field as is, so only these become numbers.
 */
export function isExactNumber(literal: string): boolean {
  const value = Number(literal);
  // "NaN" and "Infinity" round-trip through Number as text, but Tess has no
  // literal for either, so they have to stay strings. So does exponent notation
  // ("1e-10"): it survives Number but Tess has no literal for it either.
  return literal !== '' && Number.isFinite(value)
    && String(value) === literal && PLAIN_DECIMAL.test(literal);
}

/**
 * Whether the function currently being written belongs to the object that owns
 * this costume/sound. Inside such a function the resource name is unambiguous,
 * so it can be written by name instead of by raw entry id (index.ts).
 */
export function ownsResource(ctx: DecompileContext, info: ResourceInfo | undefined): boolean {
  return Boolean(ctx.functionOwnerId) && info?.owner?.id === ctx.functionOwnerId;
}

/**
 * Entry stores every field value as a string; turn one back into the Tess
 * literal that compiles to the same value.
 */
export function tessLiteral(value: unknown): string {
  if (typeof value === 'number') return tessNumber(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const text = String(value ?? '');
  // Entry booleans as values are "TRUE"/"FALSE"; older works use lowercase too.
  if (text === 'TRUE' || text === 'true') return 'true';
  if (text === 'FALSE' || text === 'false') return 'false';
  if (PLAIN_DECIMAL.test(text)) return text;
  return tessString(text);
}

/** `target.push(...items)` without the engine's argument limit, which a large work passes. */
export function append<T>(target: T[], items: Iterable<T>): void {
  for (const item of items) target.push(item);
}
