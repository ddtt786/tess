import assert from 'node:assert/strict';
import { parse } from '@tess/parser';
import type { Expr, ParseRoot, StartRule, Stmt } from '@tess/parser';

/**
 * Wraps statements in an object's when block.
 *
 * @param code statements to wrap
 * @param kind declaration kind (default 'object')
 * @returns wrapped source
 */
export function inObject(code: string, kind = 'object'): string {
  const indented = code.split('\n').map((line) => `    ${line}`).join('\n');
  return `${kind} "o":\n  when start do\n${indented}\n  end\nend`;
}

const attempt = (source: string, startRule?: StartRule) => parse(source, { startRule, validate: false });

/**
 * Asserts the source parses; no semantic checks.
 *
 * @param source source to parse
 * @param label test label
 */
export function assertParses(source: string, label = source.slice(0, 40)) {
  const result = attempt(source);
  assert.ok(result.ok, `파싱에 실패했습니다 [${label}]\n${result.errors[0]?.message ?? ''}`);
}

/**
 * Asserts the source fails to parse.
 *
 * @param source source to parse
 * @param label test label
 */
export function assertRejects(source: string, label = source.slice(0, 40)) {
  assert.ok(!attempt(source).ok, `파싱에 성공하면 안 됩니다 [${label}]`);
}

/**
 * Parses one expression to an AST.
 *
 * @param source expression source
 * @returns AST node
 */
export function expr(source: string): any {
  const result = attempt(source, 'Expr');
  assert.ok(result.ok, `표현식 파싱 실패: ${source}\n${result.errors[0]?.message ?? ''}`);
  return strip(result.ast);
}

/**
 * Parses one statement to an AST.
 *
 * @param source statement source
 * @returns AST node
 */
export function stmt(source: string): any {
  const result = attempt(source, 'Statement');
  assert.ok(result.ok, `문장 파싱 실패: ${source}\n${result.errors[0]?.message ?? ''}`);
  return strip(result.ast);
}

/**
 * Strips `loc` from an AST for structural comparison.
 *
 * @param node AST node
 * @returns node without locations
 */
export function strip(node: unknown): any {
  return JSON.parse(JSON.stringify(node, (key, value) => (key === 'loc' ? undefined : value)));
}

export { parse };
