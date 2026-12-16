/**
 * @fileoverview Integer kernels: frame-free functions with loops whose values stay whole numbers,
 * emitted as MoonBit over 32/64-bit list cells (`int-runtime.mbt`). A function qualifies when:
 *
 * 1. its blocks are the ones below, with no division outside `floor`·`ceil`·`round`;
 * 2. every loop round ends in a jump (`skip`), so no round gives up the frame;
 * 3. its variables and lists are global and not slide or stored;
 * 4. everything it calls qualifies, and the call graph has no cycle.
 *
 * Only functions whose call tree holds a loop become entry points. Each function is written twice:
 * once for runs where every list it reaches has 32-bit cells, once for mixed widths.
 */
import {
  carriedTrick,
  collectParams,
  findFunctionDefine,
  functionBody,
  parseScript,
  slotTrick,
  type FunctionEntry,
  type RawBlock,
} from '../compile/codegen.ts';
import type { Variable } from '../runtime/model.ts';
import { functionLabel, saveFunctionKind } from '../runtime/save.ts';

/** Byte address of the global slots (f64 each). Matches `int-runtime.mbt`. */
export const INT_GLOBALS = 65536;
/** Byte address of the list descriptors, 32 bytes each. */
export const INT_LISTS = 131072;
/** Where a 32-bit store that overflowed leaves `list + 1`. */
export const INT_WIDEN = INT_LISTS - 8;
/** Bytes per descriptor: base, length, lowest and highest written index, wide flag. */
export const INT_DESCRIPTOR = 32;
/** Largest magnitude the kernel carries. */
export const INT_LIMIT = 2 ** 53;

const MAX_GLOBALS = (INT_WIDEN - INT_GLOBALS) / 8;

export interface IntRoot {
  /** Wasm export. */
  name: string;
  arity: number;
  /** Indexes into `IntKernelPlan.lists` / `globals` that the call tree reaches. */
  lists: number[];
  globals: number[];
}

export interface IntKernelPlan {
  /** MoonBit source, built with `int-runtime.mbt` before it. */
  source: string;
  /** Function table index → entry point. */
  roots: Map<number, IntRoot>;
  /** Variable table index of each list slot. */
  lists: number[];
  /** Variable table index of each global slot. */
  globals: number[];
  /** Deepest chain of kernel calls. */
  depth: number;
  rejected: Map<string, string>;
}

type Kind = 'int' | 'bool' | 'ratio';

interface IValue {
  code: string;
  kind: Kind;
  /** Largest magnitude the value can have; past 2^53 an operation is checked. */
  bound: number;
  /** Dividend and divisor of a `/`, which only `floor`·`ceil`·`round` may take. */
  ratio?: [string, string];
}

/** Magnitude of a 32-bit cell. */
const CELL = 2 ** 31;

/** Bounds tried for the cells of grouped reads, under a guard on each list's largest magnitude. */
const GROUP_BOUNDS = [31, 26, 24, 22, 20, 16];

/** Read rule of the slot a literal sits in; see `plan.ts` for the same split. */
type Slot = 'num' | 'raw' | 'cmp' | 'bool' | 'plus' | 'index';

const LIST_KEYWORDS = new Set(['FIRST', 'LAST', 'RANDOM']);

class Reject extends Error {}

function reject(why: string): never {
  throw new Reject(why);
}

function isBlock(value: unknown): value is RawBlock {
  return typeof value === 'object' && value !== null && typeof (value as RawBlock).type === 'string';
}

function text(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  return value === null || value === undefined ? '' : String(value);
}

function whole(n: number): boolean {
  return Number.isInteger(n) && Math.abs(n) <= INT_LIMIT;
}

/** A whole number that prints back as the value it is stored as, or null. */
export function canonicalInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return whole(value) ? value : null;
  }
  if (typeof value !== 'string' || value === '') {
    return null;
  }
  const n = Number(value);
  return whole(n) && String(n) === value ? n : null;
}

function int(n: number): string {
  return n < 0 ? `(${n}L)` : `${n}L`;
}

function literalText(param: unknown): string | null {
  if (isBlock(param)) {
    return param.type === 'number' || param.type === 'text' ? text(param.params[0] ?? '') : null;
  }
  return param === null || param === undefined ? null : text(param);
}

/** A literal read the way the block holding it would read it. */
function constant(raw: string, slot: Slot): IValue {
  let n: number;
  switch (slot) {
    case 'bool': {
      const parsed = Number(raw);
      return { code: Number.isNaN(parsed) ? 'true' : String(Boolean(parsed)), kind: 'bool', bound: 1 };
    }
    case 'num':
      n = parseFloat(raw) || 0;
      break;
    case 'plus':
      if (!/^-?\d+\.?\d*$/.test(raw)) {
        reject(`literal ${JSON.stringify(raw)}`);
      }
      n = parseFloat(raw) || 0;
      break;
    case 'cmp':
    case 'index':
      if (raw.trim() === '' || (slot === 'index' && LIST_KEYWORDS.has(raw))) {
        reject(`literal ${JSON.stringify(raw)}`);
      }
      n = Number(raw);
      break;
    default:
      n = canonicalInt(raw) ?? NaN;
  }
  if (!whole(n)) {
    reject(`literal ${JSON.stringify(raw)}`);
  }
  return { code: int(n + 0), kind: 'int', bound: Math.abs(n) };
}

/** Whether a loop body ends every round with a jump, so no round costs a frame. */
function endsInJump(body: RawBlock[]): boolean {
  const last = body[body.length - 1];
  if (!last) {
    return false;
  }
  if (carriedTrick(last)) {
    return true;
  }
  if (last.type === 'wait_until_true' && slotTrick(last.params[0])) {
    return true;
  }
  return last.type === 'stop_repeat';
}

interface Emitted {
  narrow: string;
  wide: string;
  calls: Set<number>;
  lists: Set<number>;
  globals: Set<number>;
  loops: boolean;
}

/**
 * Plans the integer kernel for a work. A plan with no roots means nothing
 * qualified; `rejected` says why each function stayed behind.
 */
export function planIntKernel(
  objects: Array<{ script: string | RawBlock[][] }>,
  functions: FunctionEntry[],
  variables: Variable[],
): IntKernelPlan {
  const varIndex = new Map<string, number>();
  variables.forEach((variable, index) => varIndex.set(variable.id, index));
  const funcIndex = new Map<string, number>();
  functions.forEach((fn, index) => funcIndex.set(fn.id, index));
  const rejected = new Map<string, string>();

  const listSlot = new Map<number, number>();
  const globalSlot = new Map<number, number>();

  function usable(index: number | undefined, list: boolean): number {
    const variable = index === undefined ? undefined : variables[index];
    if (!variable || variable.objectId || variable.isSlide || variable.isStored || variable.isList !== list) {
      return reject(`${list ? 'list' : 'variable'} not global`);
    }
    const slots = list ? listSlot : globalSlot;
    let slot = slots.get(index!);
    if (slot === undefined) {
      slot = slots.size;
      slots.set(index!, slot);
    }
    return slot;
  }

  // State of the function being written.
  let wide = false;
  let params = new Map<string, string>();
  let locals = new Map<string, string>();
  let calls = new Set<number>();
  let lists = new Set<number>();
  let globals = new Set<number>();
  let loops = false;
  let loopDepth = 0;
  /** Lists each open loop writes, and whether it calls out (which may write any). */
  let open: Array<{ dirty: Set<number>; calls: boolean }> = [];
  let counter = 0;
  /** List reads a grouped range check already covers, by block. */
  let unchecked = new Map<RawBlock, string>();
  /** Magnitude those reads are guarded to. */
  let uncheckedBound = CELL;

  function need(value: IValue): IValue {
    if (value.kind === 'ratio') {
      reject('division');
    }
    if (value.kind === 'bool') {
      reject('judgement as number');
    }
    return value;
  }

  function asInt(value: IValue): string {
    return need(value).code;
  }

  function sum(a: IValue, b: IValue, sign: '+' | '-'): IValue {
    const bound = a.bound + b.bound;
    if (bound < INT_LIMIT) {
      return { code: `(${a.code} ${sign} ${b.code})`, kind: 'int', bound };
    }
    return { code: `${sign === '+' ? 'add' : 'sub'}(${a.code}, ${b.code})`, kind: 'int', bound: INT_LIMIT };
  }

  function product(a: IValue, b: IValue): IValue {
    const bound = a.bound * b.bound;
    if (bound < INT_LIMIT) {
      return { code: `(${a.code} * ${b.code})`, kind: 'int', bound };
    }
    if (a.bound <= CELL && b.bound <= CELL) {
      return { code: `chk(${a.code} * ${b.code})`, kind: 'int', bound: INT_LIMIT };
    }
    return { code: `mul(${a.code}, ${b.code})`, kind: 'int', bound: INT_LIMIT };
  }

  function asBool(value: IValue): string {
    if (value.kind === 'ratio') {
      reject('division');
    }
    return value.kind === 'bool' ? value.code : `(${value.code} != 0L)`;
  }

  function value(param: unknown, slot: Slot): IValue {
    if (!isBlock(param)) {
      return constant(text(param), slot);
    }
    const p = param.params;
    switch (param.type) {
      case 'number':
      case 'text':
        return constant(text(p[0] ?? ''), slot);
      case 'True':
        return { code: 'true', kind: 'bool', bound: 1 };
      case 'False':
        return { code: 'false', kind: 'bool', bound: 1 };
      case 'calc_basic':
        return binary(text(p[1] ?? 'PLUS'), p[0], p[2]);
      case 'calc_plus':
        return binary('PLUS', p[0], p[2]);
      case 'calc_minus':
        return binary('MINUS', p[0], p[2]);
      case 'calc_times':
        return binary('MULTI', p[0], p[2]);
      case 'calc_divide':
        return binary('DIVIDE', p[0], p[2]);
      case 'calc_operation': {
        const raw = text(p[3] ?? '');
        const name = raw.indexOf('_') > 0 ? raw.split('_')[0]! : raw;
        const inner = value(p[1], 'num');
        if (inner.kind === 'ratio' && (name === 'floor' || name === 'ceil' || name === 'round')) {
          return { code: `${name}_div(${inner.ratio![0]}, ${inner.ratio![1]})`, kind: 'int', bound: inner.bound + 1 };
        }
        if (name === 'abs') {
          return { code: `${asInt(inner)}.abs()`, kind: 'int', bound: inner.bound };
        }
        if (name === 'floor' || name === 'ceil' || name === 'round') {
          return need(inner);
        }
        return reject(`math ${name}`);
      }
      case 'quotient_and_mod': {
        const a = need(value(p[1], 'num'));
        const b = need(value(p[3], 'num'));
        const quotient = text(p[5] ?? 'QUOTIENT') === 'QUOTIENT';
        return {
          code: `${quotient ? 'fdiv' : 'fmod'}(${a.code}, ${b.code})`,
          kind: 'int',
          bound: quotient ? a.bound : b.bound,
        };
      }
      case 'calc_mod': {
        const a = need(value(p[0], 'num'));
        const b = need(value(p[2], 'num'));
        return { code: `tmod(${a.code}, ${b.code})`, kind: 'int', bound: Math.min(a.bound, b.bound) };
      }
      case 'calc_share': {
        const a = need(value(p[0], 'num'));
        return { code: `fdiv(${a.code}, ${asInt(value(p[2], 'num'))})`, kind: 'int', bound: a.bound };
      }
      case 'boolean_basic_operator':
        return compare(text(p[1] ?? 'EQUAL'), p[0], p[2]);
      case 'boolean_equal':
        return compare('EQUAL', p[0], p[2]);
      case 'boolean_bigger':
        return compare('GREATER', p[0], p[2]);
      case 'boolean_smaller':
        return compare('LESS', p[0], p[2]);
      case 'boolean_and_or':
        return combine(text(p[1] ?? 'AND'), p[0], p[2]);
      case 'boolean_and':
        return combine('AND', p[0], p[2]);
      case 'boolean_or':
        return combine('OR', p[0], p[2]);
      case 'boolean_not':
        return { code: `not(${asBool(value(p[1], 'bool'))})`, kind: 'bool', bound: 1 };
      case 'get_variable': {
        const slot = usable(varIndex.get(text(p[0])), false);
        globals.add(slot);
        return { code: `gget(${slot})`, kind: 'int', bound: INT_LIMIT };
      }
      case 'value_of_index_from_list': {
        const k = usable(varIndex.get(text(p[1])), true);
        lists.add(k);
        const ready = unchecked.get(param);
        if (ready) {
          return { code: ready, kind: 'int', bound: uncheckedBound };
        }
        const at = asInt(value(p[3], 'index'));
        return {
          code: wide ? `rd(b${k}, n${k}, w${k}, ${at})` : `rd32(b${k}, n${k}, ${at})`,
          kind: 'int',
          bound: wide ? INT_LIMIT : CELL,
        };
      }
      case 'length_of_list': {
        const k = usable(varIndex.get(text(p[1])), true);
        lists.add(k);
        return { code: `n${k}.to_int64()`, kind: 'int', bound: CELL };
      }
      case 'get_func_variable': {
        const name = locals.get(text(p[0]));
        return name ? { code: name, kind: 'int', bound: INT_LIMIT } : reject('function local');
      }
      default: {
        if (param.type.startsWith('func_')) {
          return { code: call(param, true), kind: 'int', bound: INT_LIMIT };
        }
        const name = params.get(param.type);
        return name ? { code: name, kind: 'int', bound: INT_LIMIT } : reject(param.type);
      }
    }
  }

  function binary(operator: string, left: unknown, right: unknown): IValue {
    const slot: Slot = operator === 'PLUS' ? 'plus' : 'num';
    const a = need(value(left, slot));
    const b = need(value(right, slot));
    switch (operator) {
      case 'PLUS':
        return sum(a, b, '+');
      case 'MINUS':
        return sum(a, b, '-');
      case 'MULTI':
        return product(a, b);
      default:
        return { code: 'ratio', kind: 'ratio', bound: a.bound, ratio: [a.code, b.code] };
    }
  }

  function compare(operator: string, left: unknown, right: unknown): IValue {
    const ops: Record<string, string> = {
      EQUAL: '==', NOT_EQUAL: '!=', GREATER: '>', LESS: '<', GREATER_OR_EQUAL: '>=', LESS_OR_EQUAL: '<=',
    };
    const a = asInt(value(left, 'cmp'));
    const b = asInt(value(right, 'cmp'));
    return { code: `(${a} ${ops[operator] ?? '=='} ${b})`, kind: 'bool', bound: 1 };
  }

  function combine(operator: string, left: unknown, right: unknown): IValue {
    for (const side of [left, right]) {
      // `Boolean("0")` is true while `Boolean(0)` is false.
      if (!isBlock(side) || side.type === 'number' || side.type === 'text') {
        reject('literal in and/or');
      }
    }
    const a = asBool(value(left, 'bool'));
    const b = asBool(value(right, 'bool'));
    return { code: `${operator === 'AND' ? 'both_and' : 'both_or'}(${a}, ${b})`, kind: 'bool', bound: 1 };
  }

  function call(block: RawBlock, asValue: boolean): string {
    const target = funcIndex.get(block.type.slice('func_'.length));
    if (target === undefined) {
      return reject(block.type);
    }
    const define = findFunctionDefine(parseScript(functions[target]!.content))?.[0];
    if (asValue && define?.type !== 'function_create_value') {
      reject(`${block.type} has no value`);
    }
    calls.add(target);
    open.forEach((context) => {
      context.calls = true;
    });
    const args = collectParams(define?.params[0]).map((_, at) => asInt(value(block.params[at], 'raw')));
    return `${wide ? 'fw' : 'f'}${target}(${args.join(', ')})`;
  }

  /** A local or parameter, optionally plus or minus a whole literal. */
  function indexForm(param: unknown): { base: string; offset: number } | null {
    const named = (node: unknown): string | null => {
      if (!isBlock(node)) {
        return null;
      }
      if (node.type === 'get_func_variable') {
        return locals.get(text(node.params[0])) ?? null;
      }
      return params.get(node.type) ?? null;
    };
    const literal = (node: unknown, slot: Slot): number | null => {
      const raw = literalText(node);
      if (raw === null) {
        return null;
      }
      try {
        return Number(constant(raw, slot).code.replace(/[()L]/g, ''));
      } catch {
        return null;
      }
    };
    const base = named(param);
    if (base) {
      return { base, offset: 0 };
    }
    if (!isBlock(param)) {
      return null;
    }
    const p = param.params;
    const operator = param.type === 'calc_basic' ? text(p[1] ?? 'PLUS')
      : param.type === 'calc_plus' ? 'PLUS' : param.type === 'calc_minus' ? 'MINUS' : '';
    if (operator === 'PLUS') {
      const left = named(p[0]);
      const right = named(p[2]);
      const a = left ? literal(p[2], 'plus') : right ? literal(p[0], 'plus') : null;
      return a === null ? null : { base: (left ?? right)!, offset: a };
    }
    if (operator === 'MINUS') {
      const left = named(p[0]);
      const b = left ? literal(p[2], 'num') : null;
      return b === null ? null : { base: left!, offset: -b };
    }
    return null;
  }

  /**
   * Reads of one list at `v + c` for several constants c share one range check
   * on the two ends and one address, in the 32-bit copy.
   */
  function grouped(param: unknown): { guard: string; setup: string; reads: Map<RawBlock, string>; lists: number[] } | null {
    if (wide) {
      return null;
    }
    const found = new Map<string, Array<{ block: RawBlock; k: number; base: string; offset: number }>>();
    const walk = (node: unknown): void => {
      if (!isBlock(node)) {
        return;
      }
      if (node.type === 'value_of_index_from_list') {
        const index = varIndex.get(text(node.params[1]));
        const variable = index === undefined ? undefined : variables[index];
        const form = indexForm(node.params[3]);
        if (variable?.isList && form && listSlot.has(index!)) {
          const k = listSlot.get(index!)!;
          const key = `${k}|${form.base}`;
          found.set(key, [...(found.get(key) ?? []), { block: node, k, ...form }]);
        }
      }
      node.params?.forEach(walk);
    };
    walk(param);
    const groups = [...found.values()].filter((group) => group.length >= 2);
    if (!groups.length) {
      return null;
    }
    const reads = new Map<RawBlock, string>();
    const guard: string[] = [];
    let setup = '';
    for (const group of groups) {
      const { k, base } = group[0]!;
      const offsets = group.map((read) => read.offset);
      const at = `p${k}_${base}`;
      guard.push(`inr(n${k}, ${base} + ${int(Math.min(...offsets))})`, `inr(n${k}, ${base} + ${int(Math.max(...offsets))})`);
      setup += `let ${at} = b${k} + (${base}.to_int() - 1) * 4\n`;
      for (const read of group) {
        reads.set(read.block, `i32_load(${at} + ${read.offset * 4}).to_int64()`);
      }
    }
    return { guard: guard.join(' && '), setup, reads, lists: groups.map((group) => group[0]!.k) };
  }

  /** An assignment, with the grouped-read form in front of the plain one when it applies. */
  function assign(target: (code: string) => string, param: unknown, ind: string): string {
    const plain = `${ind}${target(asInt(value(param, 'raw')))}\n`;
    const group = grouped(param);
    if (!group) {
      return plain;
    }
    // The bound with the fewest checked operations, guarded on each list's largest magnitude.
    let best: { bits: number; code: string; checks: number } | null = null;
    for (const bits of GROUP_BOUNDS) {
      unchecked = group.reads;
      uncheckedBound = 2 ** bits;
      const code = asInt(value(param, 'raw'));
      const checks = (code.match(/\b(?:add|sub|mul|chk)\(/g) ?? []).length;
      if (!best || checks < best.checks) {
        best = { bits, code, checks };
      }
    }
    unchecked = new Map();
    uncheckedBound = CELL;
    const fast = best!.code;
    const guard = best!.bits < 31
      ? `${group.guard} && ${group.lists.map((k) => magnitudeCheck(k, 2 ** best!.bits)).join(' && ')}`
      : group.guard;
    return `${ind}if ${guard} {\n` +
      group.setup.split('\n').filter(Boolean).map((line) => `${ind}  ${line}\n`).join('') +
      `${ind}  ${target(fast)}\n${ind}} else {\n  ${plain}${ind}}\n`;
  }

  /** A list's largest magnitude against a limit, settled where the check can be hoisted. */
  function magnitudeCheck(k: number, limit: number): string {
    return `\u0000${k}:${limit}\u0000`;
  }

  /** Checks left in `code` read the descriptor where they stand. */
  function settleChecks(code: string): string {
    return code.replace(/\u0000(\d+):(\d+)\u0000/g, (_, k, limit) => `(list_mag(${k}) <= ${limit}L)`);
  }

  function loop(head: string, check: string, body: RawBlock[], ind: string, step = ''): string {
    if (!endsInJump(body)) {
      reject('loop round costs a frame');
    }
    loops = true;
    const spin = `s${counter++}`;
    const context = { dirty: new Set<number>(), calls: false };
    open.push(context);
    loopDepth += 1;
    let inner = stack(body, `${ind}  `);
    loopDepth -= 1;
    open.pop();
    // A loop that writes none of a list and calls nothing cannot change that list's
    // magnitude, so its checks are read once before the loop.
    let hoisted = '';
    if (!context.calls) {
      const named = new Map<string, string>();
      inner = inner.replace(/\u0000(\d+):(\d+)\u0000/g, (all, k: string, limit: string) => {
        if (context.dirty.has(Number(k))) {
          return all;
        }
        let name = named.get(all);
        if (!name) {
          name = `g${counter++}`;
          named.set(all, name);
          hoisted += `${ind}let ${name} = list_mag(${k}) <= ${limit}L\n`;
        }
        return name;
      });
    }
    return `${head}${hoisted}${ind}let mut ${spin} = 0\n${ind}while ${check} {\n${step}` +
      `${ind}  ${spin} = ${spin} + 1\n${ind}  if ${spin} >= SPIN {\n${ind}    halt()\n${ind}  }\n` +
      `${inner}${ind}}\n`;
  }

  function statement(block: RawBlock, ind: string): string {
    const p = block.params;
    const jump = carriedTrick(block) ?? (block.type === 'wait_until_true' ? slotTrick(p[0]) : null) ??
      (block.type === 'stop_repeat' ? 'break' : null);
    if (jump) {
      return loopDepth > 0 ? `${ind}${jump}\n` : reject(`${jump} outside a loop`);
    }
    switch (block.type) {
      case 'set_variable': {
        const slot = usable(varIndex.get(text(p[0])), false);
        globals.add(slot);
        return assign((code) => `gset(${slot}, ${code})`, p[1], ind);
      }
      case 'set_func_variable': {
        const name = locals.get(text(p[0]));
        if (!name) {
          reject('function local');
        }
        return assign((code) => `${name} = ${code}`, p[1], ind);
      }
      case 'change_value_list_index': {
        const k = usable(varIndex.get(text(p[0])), true);
        lists.add(k);
        open.forEach((context) => context.dirty.add(k));
        const at = asInt(value(p[1], 'index'));
        const stored = asInt(value(p[2], 'raw'));
        return wide
          ? `${ind}wr(${k}, b${k}, n${k}, w${k}, ${at}, ${stored})\n`
          : `${ind}wr32(${k}, b${k}, n${k}, ${at}, ${stored})\n`;
      }
      case '_if':
        return `${ind}if ${asBool(value(p[0], 'bool'))} {\n${stack(block.statements?.[0] ?? [], `${ind}  `)}${ind}}\n`;
      case 'if_else':
        return `${ind}if ${asBool(value(p[0], 'bool'))} {\n${stack(block.statements?.[0] ?? [], `${ind}  `)}` +
          `${ind}} else {\n${stack(block.statements?.[1] ?? [], `${ind}  `)}${ind}}\n`;
      case 'repeat_basic': {
        const count = asInt(value(p[0], 'num'));
        const left = `r${counter++}`;
        return loop(`${ind}let mut ${left} : Int64 = ${count}\n`, `${left} > 0L`,
          block.statements?.[0] ?? [], ind, `${ind}  ${left} = ${left} - 1L\n`);
      }
      case 'repeat_while_true': {
        const until = text(p[1] ?? 'until') === 'until';
        const condition = asBool(value(p[0], 'bool'));
        return loop('', until ? `not(${condition})` : condition, block.statements?.[0] ?? [], ind);
      }
      case 'repeat_inf':
        return loop('', 'true', block.statements?.[0] ?? [], ind);
      default:
        if (block.type.startsWith('func_')) {
          return `${ind}let _ = ${call(block, false)}\n`;
        }
        return reject(block.type);
    }
  }

  function stack(blocks: RawBlock[], ind: string): string {
    return blocks.map((block) => statement(block, ind)).join('');
  }

  function emitOne(fn: FunctionEntry, index: number, asWide: boolean): string {
    const content = parseScript(fn.content);
    const stackBlocks = findFunctionDefine(content);
    const define = stackBlocks?.[0];
    if (saveFunctionKind(functionLabel(fn.content)) !== undefined) {
      reject('runtime save');
    }
    if (!define) {
      reject('no definition');
    }
    wide = asWide;
    params = new Map(collectParams(define!.params[0]).map((name, at) => [name, `a${at}`]));
    locals = new Map();
    unchecked = new Map();
    loopDepth = 0;
    open = [];
    counter = 0;
    let declarations = '';
    for (const local of fn.localVariables ?? []) {
      const start = canonicalInt(local.value ?? 0);
      if (start === null) {
        reject(`function local ${local.name}`);
      }
      const name = `l${locals.size}`;
      locals.set(local.id, name);
      declarations += `  let mut ${name} : Int64 = ${int(start! + 0)}\n`;
    }
    const body = settleChecks(stack(functionBody(stackBlocks!), '  '));
    const answer = define!.type === 'function_create_value' ? asInt(value(define!.params[3], 'raw')) : '0L';
    const prologue = [...lists].sort((a, b) => a - b).map((k) =>
      `  let b${k} = list_base(${k})\n  let n${k} = list_len(${k})\n${asWide ? `  let w${k} = list_wide(${k})\n` : ''}`).join('');
    const args = [...params.values()].map((name) => `${name} : Int64`).join(', ');
    return `fn ${asWide ? 'fw' : 'f'}${index}(${args}) -> Int64 {\n${prologue}${declarations}${body}  ${answer}\n}\n`;
  }

  function emit(fn: FunctionEntry, index: number): Emitted {
    calls = new Set();
    lists = new Set();
    globals = new Set();
    loops = false;
    // The list prologue is only known after the body, so each copy is written twice.
    emitOne(fn, index, false);
    const narrow = emitOne(fn, index, false);
    const narrowLists = lists;
    lists = new Set();
    emitOne(fn, index, true);
    const wideText = emitOne(fn, index, true);
    return { narrow, wide: wideText, calls, lists: new Set([...narrowLists, ...lists]), globals, loops };
  }

  // Pass one: who qualifies.
  const results: Array<Emitted | null> = functions.map((fn, index) => {
    try {
      return emit(fn, index);
    } catch (error) {
      if (!(error instanceof Reject)) {
        throw error;
      }
      rejected.set(fn.id, error.message);
      return null;
    }
  });
  let settled = false;
  while (!settled) {
    settled = true;
    results.forEach((result, index) => {
      if (!result) {
        return;
      }
      for (const target of result.calls) {
        if (!results[target]) {
          results[index] = null;
          rejected.set(functions[index]!.id, `calls ${functions[target]?.id ?? target}`);
          settled = false;
          return;
        }
      }
    });
  }
  const depths = new Map<number, number>();
  const depthOf = (index: number, seen: Set<number>): number => {
    if (seen.has(index)) {
      return Infinity;
    }
    const known = depths.get(index);
    if (known !== undefined) {
      return known;
    }
    seen.add(index);
    let deepest = 0;
    for (const target of results[index]!.calls) {
      deepest = Math.max(deepest, depthOf(target, seen));
    }
    seen.delete(index);
    depths.set(index, deepest + 1);
    return deepest + 1;
  };
  results.forEach((result, index) => {
    if (result && !Number.isFinite(depthOf(index, new Set()))) {
      results[index] = null;
      rejected.set(functions[index]!.id, 'calls itself');
    }
  });

  // Roots: kept functions that something outside the kernel calls, with a loop in reach.
  const outside = new Set<number>();
  const noteCalls = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(noteCalls);
      return;
    }
    if (!isBlock(node)) {
      return;
    }
    if (node.type.startsWith('func_')) {
      const target = funcIndex.get(node.type.slice('func_'.length));
      if (target !== undefined) {
        outside.add(target);
      }
    }
    node.params?.forEach(noteCalls);
    node.statements?.forEach(noteCalls);
  };
  objects.forEach((object) => noteCalls(parseScript(object.script)));
  functions.forEach((fn, index) => {
    if (!results[index]) {
      noteCalls(parseScript(fn.content));
    }
  });
  const reach = (index: number, into = new Set<number>()): Set<number> => {
    if (!into.has(index)) {
      into.add(index);
      results[index]!.calls.forEach((target) => reach(target, into));
    }
    return into;
  };
  const rootIndexes = results
    .map((result, index) => index)
    .filter((index) => results[index] && outside.has(index) && [...reach(index)].some((at) => results[at]!.loops));
  const empty: IntKernelPlan = { source: '', roots: new Map(), lists: [], globals: [], depth: 0, rejected };
  if (!rootIndexes.length) {
    return empty;
  }

  // Pass two: only what the roots reach, with slots numbered for them alone.
  listSlot.clear();
  globalSlot.clear();
  const used = new Set<number>();
  rootIndexes.forEach((index) => reach(index, used));
  const final = new Map<number, Emitted>();
  for (const index of [...used].sort((a, b) => a - b)) {
    final.set(index, emit(functions[index]!, index));
  }
  if (globalSlot.size > MAX_GLOBALS) {
    return empty;
  }
  const roots = new Map<number, IntRoot>();
  const exportsSource: string[] = [];
  for (const index of rootIndexes) {
    const reached = reach(index);
    const rootLists = new Set<number>();
    const rootGlobals = new Set<number>();
    reached.forEach((at) => {
      final.get(at)!.lists.forEach((k) => rootLists.add(k));
      final.get(at)!.globals.forEach((g) => rootGlobals.add(g));
    });
    const define = findFunctionDefine(parseScript(functions[index]!.content))![0]!;
    const arity = collectParams(define.params[0]).length;
    const name = `k${index}`;
    roots.set(index, {
      name,
      arity,
      lists: [...rootLists].sort((a, b) => a - b),
      globals: [...rootGlobals].sort((a, b) => a - b),
    });
    const params = Array.from({ length: arity }, (_, at) => `a${at} : Double`);
    const args = Array.from({ length: arity }, (_, at) => `a${at}.to_int64()`).join(', ');
    exportsSource.push(
      `pub fn ${name}(${[...params, 'wide : Double'].join(', ')}) -> Double {\n` +
      `  if wide != 0.0 {\n    fw${index}(${args}).to_double()\n  } else {\n    f${index}(${args}).to_double()\n  }\n}\n`,
    );
  }
  const bodies = [...final.values()].flatMap((emitted) => [emitted.narrow, emitted.wide]);
  const invert = (slots: Map<number, number>): number[] => {
    const out: number[] = [];
    slots.forEach((slot, variable) => {
      out[slot] = variable;
    });
    return out;
  };
  return {
    source: [...bodies, ...exportsSource].join('\n'),
    roots,
    lists: invert(listSlot),
    globals: invert(globalSlot),
    depth: Math.max(...rootIndexes.map((index) => depths.get(index) ?? 1)),
    rejected,
  };
}
