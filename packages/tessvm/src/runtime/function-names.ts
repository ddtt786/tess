/** @fileoverview Entry's own function names for a work rebuilt from Tess, whose names hold no `$`. */
import type { RawBlock } from '../compile/codegen.ts';
import { isGpuName } from '../gpu/names.ts';
import { functionLabel, saveFunctionKind } from './save.ts';

export interface NamedFunction {
  id?: unknown;
  content?: unknown;
}

const nameOf = (fn: NamedFunction): string => functionLabel(fn.content);

/**
 * Pairs the built work's function ids with entry's own functions, whose names
 * keep the `$` a Tess name cannot hold. The build keeps their order, except that
 * the save functions are written again at the end, so those pair by kind. Should
 * the counts differ, names are matched with everything but letters and digits removed.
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
  if (entry.length === made.length) {
    made.forEach((fn, index) => pairs.set(String(fn.id), entry[index]!));
    return pairs;
  }
  const bare = (fn: NamedFunction) => nameOf(fn).replace(/[^\p{L}\p{N}]/gu, "");
  const waiting = [...entry];
  for (const fn of made) {
    const at = waiting.findIndex((candidate) => bare(candidate) === bare(fn));
    if (at >= 0) pairs.set(String(fn.id), waiting.splice(at, 1)[0]!);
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
