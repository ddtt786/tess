/** @fileoverview Entry's own function names for a work rebuilt from Tess, whose names hold no `$`. */
import type { RawBlock } from '../compile/codegen.ts';
import { isGpuName } from '../gpu/names.ts';
import { functionLabel, saveFunctionKind } from './save.ts';

export interface NamedFunction {
  id?: unknown;
  content?: unknown;
}

const nameOf = (fn: NamedFunction): string => functionLabel(fn.content);

/** A name as the decompiler writes it, before it numbers repeats. */
const plainName = (fn: NamedFunction): string =>
  nameOf(fn).replace(/[^\p{L}0-9_]/gu, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

/**
 * Pairs the built work's function ids with entry's own functions, whose names
 * keep the `$` a Tess name cannot hold. Names are matched first, as a function
 * kept inside an object is built ahead of the others; then names the decompiler
 * numbered, in the order of their numbers; what is left pairs in order when the
 * counts agree. Save functions pair by kind.
 */
export function pairFunctions<T extends NamedFunction>(
  work: { functions?: T[] },
  built: { functions?: NamedFunction[] },
): Map<string, T> {
  const pairs = new Map<string, T>();
  const kindOf = (fn: NamedFunction) => saveFunctionKind(nameOf(fn));
  const saves = (work.functions ?? []).filter(kindOf);
  for (const fn of (built.functions ?? []).filter(kindOf)) {
    const save = saves.find((candidate) => kindOf(candidate) === kindOf(fn));
    if (save) pairs.set(String(fn.id), save);
  }
  const entry = (work.functions ?? []).filter((fn) => !kindOf(fn));
  const made = (built.functions ?? []).filter((fn) => !kindOf(fn));
  const match = (fns: NamedFunction[], name: (fn: NamedFunction) => string): NamedFunction[] =>
    fns.filter((fn) => {
      const wanted = name(fn);
      const at = wanted ? entry.findIndex((candidate) => plainName(candidate) === wanted) : -1;
      if (at >= 0) pairs.set(String(fn.id), entry.splice(at, 1)[0]!);
      return at < 0;
    });
  const numberOf = (fn: NamedFunction): number => Number(/_(\d+)$/.exec(plainName(fn))?.[1] ?? 0);
  const numbered = match(made, plainName).map((fn, at) => ({ fn, at }))
    .sort((a, b) => numberOf(a.fn) - numberOf(b.fn) || a.at - b.at).map(({ fn }) => fn);
  const waiting = new Set(match(numbered, (fn) => plainName(fn).replace(/_\d+$/, '')));
  const left = made.filter((fn) => waiting.has(fn));
  if (left.length === entry.length) {
    left.forEach((fn, index) => pairs.set(String(fn.id), entry[index]!));
  }
  return pairs;
}

/** Gives functions named for the graphics card their own name back. */
export function restoreGpuNames(entry: NamedFunction[], built: NamedFunction[]): void {
  if (!entry.some((fn) => isGpuName(nameOf(fn)))) {
    return;
  }
  const pairs = pairFunctions({ functions: entry }, { functions: built });
  for (const fn of built) {
    const source = pairs.get(String(fn.id));
    const name = source ? nameOf(source) : '';
    if (!isGpuName(name)) {
      continue;
    }
    const text = typeof fn.content === 'string';
    const stacks = (text ? JSON.parse(fn.content as string) : fn.content) as RawBlock[][];
    const head = stacks.flat().find((block) => block.type.startsWith('function_create'))?.params[0] as RawBlock | undefined;
    if (head?.type === 'function_field_label') {
      head.params[0] = name;
      fn.content = text ? JSON.stringify(stacks) : stacks;
    }
  }
}
