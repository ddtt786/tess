/** Public API of the Tess parser. */
import { parseSource, checkSource } from './parser/index.ts';
import type { StartRule } from './parser/index.ts';
import { lineAndColumn, validate } from './validate.ts';
import type { Diagnostic, ParseResult, ParseRoot, ProgramNode } from './ast.ts';

/** Parse options. */
export interface ParseOptions {
  validate?: boolean;
  startRule?: StartRule;
}

/** Thrown by parseOrThrow when parsing or validation fails; carries errors and warnings. */
export class TessParseError extends Error {
  errors: Diagnostic[];

  warnings: Diagnostic[];

  constructor(message: string, errors: Diagnostic[], warnings: Diagnostic[]) {
    super(message);
    this.name = 'TessParseError';
    this.errors = errors;
    this.warnings = warnings;
  }
}

/**
 * Parses Tess source into an AST with diagnostics.
 *
 * @param source source text
 * @param options parse options (validation, start rule, ...)
 * @returns ok flag, AST, errors and warnings
 * @example
 * const result = parse("var a = 1");
 * if (result.ok) {
 *   console.log(result.ast);
 * }
 */
export function parse(source: string, options: ParseOptions = {}): ParseResult {
  const { validate: runValidation = true, startRule } = options;
  const result = parseSource(source, { startRule });

  if (!result.ok) {
    const errors = result.errors.map((error) => ({
      ...lineAndColumn(source, error.offset),
      offset: error.offset,
      message: error.message,
      detail: error.detail,
    }));
    return {
      ok: false, ast: null, errors, warnings: [],
    };
  }

  const ast = result.ast!;
  if (!runValidation) {
    return {
      ok: true, ast, errors: [], warnings: [],
    };
  }

  const { errors, warnings } = validate(ast as ProgramNode, source);
  return {
    ok: errors.length === 0, ast, errors, warnings,
  };
}

/**
 * Parses source and returns the AST, throwing on failure.
 *
 * @param source source text
 * @param options parse options
 * @returns root AST node
 * @throws {TessParseError} on parse or validation errors
 * @example
 * try {
 *   const ast = parseOrThrow("var a = 1");
 * } catch (e) {
 *   console.error(e.errors);
 * }
 */
export function parseOrThrow(source: string, options: ParseOptions = {}): ParseRoot {
  const result = parse(source, options);
  if (!result.ok) {
    const first = result.errors[0]!;
    throw new TessParseError(
      first.detail ?? `${first.line}:${first.column} ${first.message}`,
      result.errors,
      result.warnings,
    );
  }
  return result.ast!;
}

/**
 * Checks syntax only, without building an AST.
 *
 * @param source source text
 * @param startRule parser rule to start from
 * @returns true when the syntax is valid
 * @example
 * const isValid = check("var a = 1");
 */
export function check(source: string, startRule?: StartRule): boolean {
  return checkSource(source, startRule);
}

export { validate, lineAndColumn };
