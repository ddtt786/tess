/**
 * @fileoverview Generates and checks automatic function parameter names.
 */

import { BUILTIN_NAMES } from './builtins.ts';

// `x` and `y` are coordinate builtins and would be shadowed, so they are skipped.
const LETTERS = [...'abcdefghijklmnopqrstuvwxyz']
  .filter((letter) => !BUILTIN_NAMES.has(letter))
  .join('');

/**
 * Automatic parameter name for an index: a..z, then a1, a2, ...
 *
 * @param index - 0-based parameter index
 * @returns generated name
 *
 * @example
 * autoParamName(0); // "a"
 * autoParamName(1); // "b"
 * autoParamName(24); // "a1"
 */
export function autoParamName(index: number): string {
  return index < LETTERS.length ? LETTERS[index] : `a${index - LETTERS.length + 1}`;
}

/**
 * Whether a name equals the automatic name for its index.
 *
 * @param name - parameter name
 * @param index - 0-based parameter index
 * @returns whether it matches
 *
 * @example
 * isAutoParamName("a", 0); // true
 * isAutoParamName("customName", 1); // false
 */
export function isAutoParamName(name: string, index: number): boolean {
  return name === autoParamName(index);
}
