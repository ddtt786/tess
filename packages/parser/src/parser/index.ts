/**
 * @fileoverview Parser entry: a wrapped API over lexer, parser and visitor, returning offset-based
 * failures the CLI can turn into line/column.
 */
import { EOF } from 'chevrotain';
import type { CstNode, ILexingError, IRecognitionException, IToken } from 'chevrotain';
import { codeFrame } from './frame.ts';
import { tokenize } from './tokens.ts';
import { parser } from './parser.ts';
import { toAst } from './visitor.ts';
import { parseProgramWithTree } from '../tree/index.ts';
import type { ParseRoot } from '../ast.ts';

/** Start rule names, as named in the language reference. */
export type StartRule = 'Program' | 'SceneFragment' | 'ObjectFragment' | 'Statement' | 'Expr';

/** Parse failure: offset, message and optional details. */
export interface ParseFailure {
  offset: number;
  message: string;
  detail: string | null;
}

/** Start rule name to parser rule. */
const START_RULES: Record<string, string> = {
  Program: 'program',
  SceneFragment: 'sceneFragment',
  ObjectFragment: 'objectFragment',
  Statement: 'statement',
  Expr: 'expr',
};

/**
 * Parser rule name for a start rule.
 *
 * @param startRule - start rule
 * @returns parser rule name
 */
function ruleFor(startRule: StartRule | undefined): string {
  const rule = START_RULES[startRule ?? 'Program'];
  if (!rule) throw new Error(`알 수 없는 시작 규칙입니다: ${startRule}`);
  return rule;
}

/**
 * Offset of a parse failure; end of source when there is no token.
 *
 * @param source - source text
 * @param token - token at the failure
 * @returns offset
 */
const offsetOf = (source: string, token: IToken | undefined) => (
  token && Number.isInteger(token.startOffset) && token.startOffset >= 0
    ? token.startOffset
    : source.length
);

/**
 * Code frame pointing at the failing position.
 *
 * @param source - source text
 * @param offset - failure offset
 * @param message - error message
 * @returns code frame
 */
function frame(source: string, offset: number, message: string): string {
  const upto = source.slice(0, offset);
  const line = upto.split('\n').length;
  const column = offset - (upto.lastIndexOf('\n') + 1) + 1;
  return codeFrame(source, line, column, message);
}

const failure = (source: string, offset: number, message: string): ParseFailure => ({
  offset,
  message,
  detail: frame(source, offset, message),
});

/** A lexer or parser failure. */
type LexOrParseError = (ILexingError & { token?: undefined }) | (IRecognitionException & { offset?: undefined });

/**
 * Converts an internal lexer/parser error into a `ParseFailure`.
 *
 * @param source - source text
 * @param error - internal error
 * @returns failure
 */
function toFailure(source: string, error: LexOrParseError): ParseFailure {
  if (error.offset !== undefined) {
    const character = JSON.stringify(source[error.offset] ?? '');
    return failure(source, error.offset, `읽을 수 없는 글자입니다: ${character}`);
  }
  return failure(source, offsetOf(source, error.token), error.message);
}

/**
 * Parses source text into an AST.
 *
 * @param source - source text
 * @param options - parse options (start rule)
 * @returns ok flag, AST and errors
 *
 * @example
 * const result = parseSource("장면 1:\n  오브젝트 1:\n    클릭했을 때:\n      안녕 말하기");
 * if (result.ok) {
 *   console.log(result.ast);
 * } else {
 *   console.error(result.errors);
 * }
 */
export function parseSource(
  source: string,
  options: { startRule?: StartRule } = {},
): { ok: boolean; ast: ParseRoot | null; errors: ParseFailure[] } {
  const rule = ruleFor(options.startRule);
  if (rule === 'program') {
    const ast = parseProgramWithTree(source);
    if (ast) return { ok: true, ast, errors: [] };
  }
  const { tokens, errors: lexErrors } = tokenize(source);

  if (lexErrors.length > 0) {
    return { ok: false, ast: null, errors: [toFailure(source, lexErrors[0])] };
  }

  parser.input = tokens;
  const cst = (parser as unknown as Record<string, () => CstNode>)[rule]!();

  if (parser.errors.length > 0) {
    return { ok: false, ast: null, errors: [toFailure(source, parser.errors[0])] };
  }

  // A rule that matched early leaves tokens unread; that counts as a failed full match.
  const next = (parser as unknown as { LA(n: number): IToken }).LA(1);
  if (next.tokenTypeIdx !== EOF.tokenTypeIdx) {
    const message = `입력의 끝이 와야 하는데 '${next.image}' 이(가) 있습니다.`;
    return { ok: false, ast: null, errors: [failure(source, offsetOf(source, next), message)] };
  }

  return { ok: true, ast: toAst(cst, source.length), errors: [] };
}

/**
 * Whether source fully matches a grammar rule.
 *
 * @param source - source text
 * @param startRule - start rule (default 'Program')
 * @returns whether it matches
 *
 * @example
 * const isValid = checkSource("10 + 20", "Expr");
 * console.log(isValid); // true
 */
export function checkSource(source: string, startRule?: StartRule): boolean {
  return parseSource(source, { startRule }).ok;
}
