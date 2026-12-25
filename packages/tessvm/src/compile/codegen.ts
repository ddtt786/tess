/**
 * @fileoverview JIT from Entry block trees to generator JavaScript, compiled once with `new Function`.
 * Frame boundaries become `yield`; literals fold at compile time; names resolve to array indices.
 */
import type { Growth, GpuPlan } from '../gpu/plan.ts';
import { isGpuName } from '../gpu/names.ts';
import { SAVE_FUNCTIONS, functionLabel, saveFunctionKind } from '../runtime/save.ts';
import { EXPANSION_API_BLOCKS } from '../runtime/expansion.ts';
import { isLooseNumber, isNumber, num as numberOf } from '../runtime/cast.ts';

/** A block as it appears in `project.json`. */
export interface RawBlock {
  id: string;
  type: string;
  params: unknown[];
  statements?: RawBlock[][];
}

export interface FunctionEntry {
  id: string;
  type: string;
  localVariables: Array<{ id: string; name: string; value: string | number }>;
  content: string | RawBlock[][];
}

export interface CompileInput {
  objects: Array<{ id: string; script: string | RawBlock[][] }>;
  variables: Array<{ id: string; name?: string; variableType?: string; objectId?: string | null }>;
  functions: FunctionEntry[];
  scenes: Array<{ id: string }>;
  messages: Array<{ id: string }>;
  tables: Array<{ id: string }>;
  /** Compiles functions that never give up a frame and never recurse as plain functions. */
  directCalls?: boolean;
  /**
   * Reads global variables and lists in place, keeps function locals in `let`
   * bindings, folds literal operands and takes integer shortcuts. Same results.
   */
  fastCode?: boolean;
  /** Function ids whose calls are reported through `O.funcCall`. */
  reportCalls?: ReadonlySet<string>;
  /** Global variable indexes a loop may keep in a local (not special, stored or slide). */
  hoistable?: ReadonlySet<number>;
  /** Loops the graphics card may run (`gpu/plan.ts`); under `fastCode` only. */
  gpu?: GpuPlan | null;
}

export interface ScriptPlan {
  targetIndex: number;
  event: string;
  filter: string | null;
  blockId: string;
  /** Index into the generated `scripts` array. */
  index: number;
}

export interface CompiledProgram {
  source: string;
  plans: ScriptPlan[];
  /** Block types the compiler did not know, with how often they appeared. */
  unknown: Map<string, number>;
}

/** Hat blocks and the runtime event each one waits for. */
const HATS: Record<string, string> = {
  when_run_button_click: 'start',
  when_some_key_pressed: 'keyPress',
  mouse_clicked: 'mouse_clicked',
  mouse_click_cancled: 'mouse_click_cancled',
  when_object_click: 'when_object_click',
  when_object_click_canceled: 'when_object_click_canceled',
  when_message_cast: 'when_message_cast',
  when_scene_start: 'when_scene_start',
  when_clone_start: 'when_clone_start',
};

/** Which param of a hat block narrows it (key code, message id). */
const HAT_FILTER: Record<string, number> = {
  when_some_key_pressed: 1,
  when_message_cast: 1,
};

const RESERVED_PARAM = /^(string|boolean)Param_/;

/**
 * How many times a loop that need not give up a frame may go round inside one
 * before it gives way anyway. Entry has no such ceiling — a work that spins
 * there hangs its page too — and neither should this one in any way a work can
 * feel: the number is a last resort against a runner that cannot be stopped,
 * set far above what a real work does in a frame rather than anywhere near it.
 */
const SPIN_LIMIT = 10_000_000;

/** Ceiling for a loop in a plain function, which cannot give the frame up; past it the script ends. */
const DIRECT_SPIN_LIMIT = 1_000_000_000;

/**
 * How deep function calls may nest before one stops running.
 *
 * Entry nests its function calls on the javascript stack, so a work that
 * recurses without end ends in a stack overflow there as well. Entry catches
 * that inside the function call: the chain unwinds, every call counts as done,
 * and the caller carries straight on with the next block.
 *
 * A thrown stack overflow cannot be answered the same way here: the generators
 * it passes through are finished by the throw, so the thread has nothing left
 * to carry on with. The wall is drawn at a fixed depth instead. Calls run on the
 * thread's own frame stack (`Thread.frames`), so the depth is not bounded by
 * the engine's stack size.
 */
const CALL_DEPTH_LIMIT = 1000000;

/** Longest chain of direct calls allowed, which bounds the javascript stack they use. */
const DIRECT_CALL_DEPTH = 256;

type Kind = 'num' | 'str' | 'bool' | 'any';

interface Value {
  code: string;
  kind: Kind;
  /** Set when the value is a compile-time constant. */
  constant?: string | number | boolean;
  /** Code giving `num(code)` more cheaply, for a number slot. */
  asNum?: string;
  /** Code giving the same list position as `code`, more cheaply. */
  asIndex?: string;
}

const NULL_VALUE: Value = { code: 'undefined', kind: 'any' };

/** Parent slots where a function local reads the same whether it holds "12" or 12. */
const NUMERIC_SLOTS: Record<string, number[]> = {
  calc_basic: [0, 2],
  boolean_basic_operator: [0, 2],
  value_of_index_from_list: [3],
  change_value_list_index: [1],
  quotient_and_mod: [1, 3],
  calc_operation: [1],
};
const CANONICAL_INT = /^-?(?:0|[1-9]\d{0,14})$/;

/** Locals of one function body that are only read in NUMERIC_SLOTS. */
function numericLocals(blocks: RawBlock[]): Set<string> {
  const seen = new Set<string>();
  const bad = new Set<string>();
  const visit = (block: RawBlock): void => {
    block.params?.forEach((param, at) => {
      if (!isBlock(param)) return;
      if (param.type === 'get_func_variable') {
        const id = text(param.params[0]);
        seen.add(id);
        if (!NUMERIC_SLOTS[block.type]?.includes(at)) bad.add(id);
        return;
      }
      visit(param);
    });
    for (const stack of block.statements ?? []) for (const inner of stack ?? []) visit(inner);
  };
  for (const block of blocks) visit(block);
  return new Set([...seen].filter((id) => !bad.has(id)));
}

const PURE_VALUES = new Set([
  'number', 'text', 'True', 'False', 'angle', 'calc_basic', 'calc_operation', 'quotient_and_mod', 'calc_mod',
  'calc_share', 'calc_plus', 'calc_minus', 'calc_times', 'calc_divide', 'boolean_basic_operator',
  'boolean_and_or', 'boolean_not', 'boolean_and', 'boolean_or', 'boolean_equal', 'boolean_bigger',
  'boolean_smaller', 'get_variable', 'get_func_variable', 'value_of_index_from_list', 'length_of_list',
]);
const NON_NULL_VALUES = new Set([
  'number', 'text', 'calc_basic', 'calc_operation', 'quotient_and_mod', 'get_variable',
  'value_of_index_from_list', 'length_of_list',
]);
const PURE_STATEMENTS = new Set([
  'set_variable', 'set_func_variable', 'change_value_list_index', 'add_value_to_list',
  '_if', 'if_else', 'repeat_basic', 'repeat_while_true', 'repeat_inf', 'stop_repeat',
]);

/**
 * Helpers of `CompileInput.fastCode`. Each takes the case it can answer the same
 * way inline and hands every other one to the function it stands for.
 */
const FAST_PRELUDE = [
  // `calcPlus` reads two int32 numbers as `(a || 0) + (b || 0)`; `| 0` is the same there.
  'const ip = (a, b) => typeof a === "number" && typeof b === "number" && (a | 0) === a && (b | 0) === b ? (a | 0) + (b | 0) : C.calcPlus(a, b);',
  // `comparable` leaves numbers as they are.
  'const ceq = (a, b) => typeof a === "number" && typeof b === "number" ? a === b : C.cmpEqual(a, b);',
  'const cne = (a, b) => typeof a === "number" && typeof b === "number" ? a !== b : C.cmpNotEqual(a, b);',
  'const cgt = (a, b) => typeof a === "number" && typeof b === "number" ? a > b : C.cmpGreater(a, b);',
  'const clt = (a, b) => typeof a === "number" && typeof b === "number" ? a < b : C.cmpLess(a, b);',
  'const cge = (a, b) => typeof a === "number" && typeof b === "number" ? a >= b : C.cmpGreaterEqual(a, b);',
  'const cle = (a, b) => typeof a === "number" && typeof b === "number" ? a <= b : C.cmpLessEqual(a, b);',
  // `listValue` of a list no clone has a copy of: a number index reads the item directly.
  'const lv = (e, k, i) => { if (typeof i !== "number") return O.listValue(e, k, i); const l = V[k]; const vs = l.values; return (vs !== null ? vs[i - 1] : l.array[i - 1]?.data) ?? 0; };',
  'const la = (vs, e, k, i) => typeof i === "number" && vs !== null ? vs[i - 1] ?? 0 : SL.lv(e, k, i);',
  'const lr = (v, e, k, i) => { if (typeof i === "number") { const vs = v.values; if (vs !== null) return vs[i - 1] ?? 0; } return SL.lv(e, k, i); };',
  'const im = (a, b) => typeof a === "number" && typeof b === "number" && (a | 0) === a && (b | 0) === b ? (a | 0) * (b | 0) : C.mulNum(n(a), n(b));',
  'const is = (a, b) => typeof a === "number" && typeof b === "number" && (a | 0) === a && (b | 0) === b ? (a | 0) - (b | 0) : C.subNum(n(a), n(b));',
  // The operators of accelerator works: `ip`, `is` and `im` over javascript's own numbers.
  'const jp = (a, b) => typeof a === "number" && typeof b === "number" ? (a || 0) + (b || 0) : C.loosePlus(a, b);',
  'const js = (a, b) => (n(a) || 0) - (n(b) || 0);',
  'const jm = (a, b) => (n(a) || 0) * (n(b) || 0);',
  // `listReplace` of a packed global list at a whole position inside it.
  'const lw = (v, e, k, i, x) => { const vs = v.values; if (typeof i === "number" && vs !== null && i >= 1 && i <= vs.length && (i | 0) === i) { vs[i - 1] = x; v.touch(); v.onStoreChange?.({ type: "replace", index: i - 1, data: x }); } else O.listReplace(e, k, i, x); };',
  // Operands and result of `C.addD`·`C.subD`·`C.mulD`, which take no boxed arguments.
  'const D = C.D;',
  'const SL = { lv };',
  'const svv = (v, x) => { v.setValue(x); v.onStoreChange?.({ type: "set", value: v.value }); };',
  'const sv = (k, x) => { const v = V[k]; v.setValue(x); v.onStoreChange?.({ type: "set", value: v.value }); };',
].join('\n');

const INLINE_NAMES = new Set(['ip', 'im', 'is', 'jp', 'jm', 'js', 'lr', 'la', 'clt', 'cle', 'cgt', 'cge', 'ceq', 'cne']);
/** Inline operator, unboxed `C` function, and the call for operands that are not both numbers. */
const ARITH_OP: Record<string, [string, string, (a: string, b: string) => string]> = {
  ip: ['+', 'addD', (a, b) => `C.calcPlus(${a}, ${b})`],
  is: ['-', 'subD', (a, b) => `C.subNum(n(${a}), n(${b}))`],
  im: ['*', 'mulD', (a, b) => `C.mulNum(n(${a}), n(${b}))`],
};
/** Inline operator of the plain javascript forms, and the call for operands that are not both numbers. */
const LOOSE_OP: Record<string, [string, (a: string, b: string) => string]> = {
  jp: ['+', (a, b) => `C.loosePlus(${a}, ${b})`],
  js: ['-', (a, b) => `js(${a}, ${b})`],
  jm: ['*', (a, b) => `jm(${a}, ${b})`],
};
const CMP_OP: Record<string, [string, string]> = {
  clt: ['<', 'cmpLess'], cle: ['<=', 'cmpLessEqual'], cgt: ['>', 'cmpGreater'],
  cge: ['>=', 'cmpGreaterEqual'], ceq: ['===', 'cmpEqual'], cne: ['!==', 'cmpNotEqual'],
};
/** `mathOp` operators that are one javascript call. */
const DIRECT_MATH: Record<string, string> = {
  abs: 'Math.abs', floor: 'Math.floor', ceil: 'Math.ceil', round: 'Math.round', root: 'Math.sqrt', ln: 'Math.log',
};
const INT_LITERAL = /^(?:0|-?[1-9]\d{0,8})$/;
const NUM_LITERAL = /^-?\d+(?:\.\d+)?$/;
const PLAIN_LOCAL = /^l\d+$/;

/** Whether a work follows the accelerator convention: it has a `$GPU` function or an `$ACCEL` variable. */
export function acceleratorWork(input: Pick<CompileInput, 'functions' | 'variables'>): boolean {
  return input.functions.some((fn) => isGpuName(functionLabel(fn.content))) ||
    input.variables.some((variable) => variable.name === '$ACCEL' && !variable.objectId);
}

/** `$GPU` functions, and those only they call. */
export function cardFunctions(input: Pick<CompileInput, 'functions' | 'objects'>): Set<number> {
  const at = new Map(input.functions.map((fn, index) => [`func_${fn.id}`, index]));
  const named = input.functions.map((fn) => isGpuName(functionLabel(fn.content)));
  if (!named.includes(true)) {
    return new Set();
  }
  const calls = (content: unknown): Set<number> => {
    const found = new Set<number>();
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit);
      } else if (isBlock(value)) {
        const target = at.get(value.type);
        if (target !== undefined) found.add(target);
        visit(value.params);
        visit(value.statements);
      }
    };
    visit(content);
    return found;
  };
  const callees = input.functions.map((fn) => calls(parseScript(fn.content)));
  const reach = (from: Iterable<number>, enter: (index: number) => boolean): Set<number> => {
    const seen = new Set<number>();
    const waiting = [...from];
    while (waiting.length) {
      const index = waiting.pop()!;
      if (seen.has(index) || !enter(index)) continue;
      seen.add(index);
      waiting.push(...callees[index]!);
    }
    return seen;
  };
  const scripts = input.objects.flatMap((object) => [...calls(parseScript(object.script))]);
  const outside = reach(scripts, (index) => !named[index]);
  return reach(named.flatMap((on, index) => (on ? [index] : [])), (index) => !outside.has(index));
}

/** Skips a quoted string starting at `i`; returns the index after it. */
function skipString(src: string, i: number): number {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length && src[j] !== quote) j += src[j] === '\\' ? 2 : 1;
  return j + 1;
}

/** Expands prelude helper calls in a plain function into inline expressions over function-local temps. */
function inlineHelpers(source: string): string {
  let temps = 0;
  const temp = (): string => `q${temps++}`;
  const expand = (src: string): string => {
    let out = '';
    for (let i = 0; i < src.length; ) {
      const ch = src[i];
      if (ch === '"' || ch === "'" || ch === '`') {
        const j = skipString(src, i);
        out += src.slice(i, j);
        i = j;
        continue;
      }
      const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 12));
      if (!m || /[\w$.]/.test(src[i - 1] ?? '')) {
        out += ch;
        i += 1;
        continue;
      }
      const name = m[0];
      if (!INLINE_NAMES.has(name) || src[i + name.length] !== '(') {
        out += name;
        i += name.length;
        continue;
      }
      const args: string[] = [];
      let depth = 0;
      let j = i + name.length + 1;
      let from = j;
      for (; j < src.length; j++) {
        const c = src[j];
        if (c === '"' || c === "'" || c === '`') { j = skipString(src, j) - 1; continue; }
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') {
          if (depth === 0) break;
          depth--;
        } else if (c === ',' && depth === 0) {
          args.push(src.slice(from, j).trim());
          from = j + 1;
        }
      }
      args.push(src.slice(from, j).trim());
      out += build(name, args.map((arg) => expand(arg)));
      i = j + 1;
    }
    return out;
  };
  const bind = (expr: string, intLit: boolean): [string, string] => {
    if (PLAIN_LOCAL.test(expr) || (intLit ? INT_LITERAL : NUM_LITERAL).test(expr)) return ['', expr];
    const t = temp();
    return [`${t} = ${expr}, `, t];
  };
  const build = (name: string, args: string[]): string => {
    if (name === 'ip' || name === 'im' || name === 'is') {
      const [op, fn, other] = ARITH_OP[name];
      const [sa, a] = bind(args[0], true);
      const [sb, b] = bind(args[1], true);
      const ia = INT_LITERAL.test(a) ? '' : `typeof ${a} === "number" && (${a} | 0) === ${a}`;
      const ib = INT_LITERAL.test(b) ? '' : `typeof ${b} === "number" && (${b} | 0) === ${b}`;
      const guard = [ia, ib].filter(Boolean).join(' && ') || 'true';
      const ra = INT_LITERAL.test(a) ? `(${a})` : `(${a} | 0)`;
      const rb = INT_LITERAL.test(b) ? `(${b})` : `(${b} | 0)`;
      // Two numbers go through `D` unboxed; anything else takes the general helper.
      const numbers = `(D[0] = ${a} || 0, D[1] = ${b} || 0, C.${fn}(), D[2])`;
      const cold = `(typeof ${a} === "number" && typeof ${b} === "number" ? ${numbers} : ${other(a, b)})`;
      return `(${sa}${sb}${guard} ? ${ra} ${op} ${rb} : ${cold})`;
    }
    if (LOOSE_OP[name]) {
      const [op, other] = LOOSE_OP[name];
      const [sa, a] = bind(args[0], false);
      const [sb, b] = bind(args[1], false);
      const literalA = NUM_LITERAL.test(a);
      const literalB = NUM_LITERAL.test(b);
      const guard = [literalA ? '' : `typeof ${a} === "number"`, literalB ? '' : `typeof ${b} === "number"`]
        .filter(Boolean).join(' && ') || 'true';
      return `(${sa}${sb}${guard} ? ${literalA ? `(${a})` : `(${a} || 0)`} ${op} ` +
        `${literalB ? `(${b})` : `(${b} || 0)`} : ${other(a, b)})`;
    }
    if (name === 'la') {
      const [vs, e, k, idx] = args;
      const [si, i] = bind(idx, false);
      return `(${si}typeof ${i} === "number" && ${vs} !== null ? ${vs}[${i} - 1] ?? 0 : SL.lv(${e}, ${k}, ${i}))`;
    }
    if (name === 'lr') {
      const [v, e, k, idx] = args;
      if (PLAIN_LOCAL.test(idx)) return `lr(${args.join(', ')})`;
      const [si, i] = bind(idx, false);
      const vs = temp();
      return `(${si}typeof ${i} === "number" && (${vs} = ${v}.values) !== null ? ${vs}[${i} - 1] ?? 0 : SL.lv(${e}, ${k}, ${i}))`;
    }
    const [op, slow] = CMP_OP[name];
    const [sa, a] = bind(args[0], false);
    const [sb, b] = bind(args[1], false);
    const ta = NUM_LITERAL.test(a) ? '' : `typeof ${a} === "number"`;
    const tb = NUM_LITERAL.test(b) ? '' : `typeof ${b} === "number"`;
    const guard = [ta, tb].filter(Boolean).join(' && ') || 'true';
    return `(${sa}${sb}${guard} ? ${a} ${op} ${b} : C.${slow}(${a}, ${b}))`;
  };
  const body = expand(source);
  if (temps === 0) return body;
  const names = Array.from({ length: temps }, (_, k) => `q${k}`).join(', ');
  return body.replace('  try {\n', `  try {\n  let ${names};\n`);
}

/** Locals that start from an integer literal and are only set to numbers, so they always hold a number. */
function typedLocals(blocks: RawBlock[], numeric: Set<string>, initial: Map<string, string>): Set<string> {
  const typed = new Set([...numeric].filter((id) => CANONICAL_INT.test(initial.get(id) ?? '')));
  const writes: Array<[string, unknown]> = [];
  const visit = (block: RawBlock): void => {
    if (block.type === 'set_func_variable') writes.push([text(block.params[0]), block.params[1]]);
    block.params?.forEach((param) => { if (isBlock(param)) visit(param); });
    for (const stack of block.statements ?? []) for (const inner of stack ?? []) visit(inner);
  };
  for (const block of blocks) visit(block);
  const intLiteral = (value: unknown): boolean => {
    if (!isBlock(value)) return CANONICAL_INT.test(String(value));
    return (value.type === 'number' || value.type === 'text') && CANONICAL_INT.test(text(value.params[0]));
  };
  const numberValue = (value: unknown): boolean => {
    if (intLiteral(value)) return true;
    if (!isBlock(value)) return false;
    if (value.type === 'get_func_variable') return typed.has(text(value.params[0]));
    if (value.type !== 'calc_basic') return false;
    if (text(value.params[1] ?? 'PLUS') !== 'PLUS') return true;
    return numberValue(value.params[0]) && numberValue(value.params[2]);
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, value] of writes) {
      if (typed.has(id) && !numberValue(value)) {
        typed.delete(id);
        changed = true;
      }
    }
  }
  return typed;
}

const FAST_COMPARE: Record<string, string> = {
  cmpEqual: 'ceq',
  cmpNotEqual: 'cne',
  cmpGreater: 'cgt',
  cmpLess: 'clt',
  cmpGreaterEqual: 'cge',
  cmpLessEqual: 'cle',
};

/** A number as javascript source, `-0` included. */
function numberLiteral(value: number): string {
  return Object.is(value, -0) ? '-0' : String(value);
}

function literal(value: unknown): string {
  return JSON.stringify(value === undefined ? null : value);
}

/**
 * `String(value)` for a slot the work fills. A json object with a `toString` of
 * its own — `{"toString": "x"}` — has no primitive form and throws on the way in,
 * which would end the compile for the whole work; it reads as empty here.
 */
function text(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return '';
  }
  try {
    return String(value);
  } catch {
    return '';
  }
}

/** `Number(value)`, which throws on the same values `text` covers. */
function number(value: unknown): number {
  try {
    return Number(value);
  } catch {
    return NaN;
  }
}

/**
 * One entry of a table keyed by the work's own text. A plain `table[key]` also
 * answers for `constructor` and every other name on `Object.prototype`, and
 * what came back would be written into the generated source.
 */
function pick<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * A block type written into a generated comment. The type is the work's own
 * text, and the whole program goes through `new Function`, so anything that
 * could close the comment or open a line of its own is dropped — otherwise a
 * crafted work writes its own javascript here. Entry's own types are word
 * characters throughout, so nothing real is lost.
 */
function comment(type: string): string {
  return `/* ${String(type).replace(/[^\w.-]+/g, ' ').slice(0, 60)} */`;
}

function isBlock(value: unknown): value is RawBlock {
  return Boolean(value) && typeof value === 'object' && typeof (value as RawBlock).type === 'string';
}

/** `UNPARKABLE_BLOCKS` of `@tess/core`: blocks a value slot only starts. */
export const UNPARKABLE_BLOCKS = new Set([
  'wait_second', 'wait_until_true', 'dialog_time', 'move_xy_time', 'locate_xy_time',
  'locate_object_time', 'rotate_by_time', 'direction_relative_duration', 'message_cast_wait',
  'ask_and_wait', 'sound_something_wait_with_block', 'sound_something_second_wait_with_block',
  'sound_from_to_and_wait', 'read_text_wait_with_block', 'stop_repeat', 'continue_repeat',
  'stop_object', 'restart_project', 'stop_run',
]);

function isParkedField(value: unknown): value is RawBlock {
  return isBlock(value) && (value.type === 'function_field_string' || value.type === 'function_field_boolean');
}

/**
 * Flow blocks that work from a value slot, and what they do to the loop they
 * sit in. Entry reads a block's slots before running the block itself, so one
 * of these put in a slot runs there — `continue_repeat` restarts the loop
 * (`continueLoop`) and `stop_repeat` ends it (`breakLoop`) — and the block that
 * carried it is never reached.
 */
const LOOP_TRICKS: Record<string, 'continue' | 'break'> = {
  continue_repeat: 'continue',
  stop_repeat: 'break',
};

/** `not(continue_repeat)` · `not(stop_repeat)` — the boolean slot these ride in. */
function slotTrick(param: unknown): 'continue' | 'break' | null {
  if (!isBlock(param) || param.type !== 'boolean_not') return null;
  const inner = param.params?.[1];
  return isBlock(inner) ? pick(LOOP_TRICKS, inner.type) ?? null : null;
}

/**
 * Whether reading a slot can be felt. Entry reads every slot before it runs the
 * block, so a slot beside the flow block is read for real — a plain value is
 * nothing, but a function call or a statement parked in a `function_field_*`
 * wrapper does something, and a block carrying one of those is left alone.
 */
function inertValue(param: unknown): boolean {
  if (!isBlock(param)) return true;
  if ((param.statements?.length ?? 0) > 0) return false;
  if (param.type.startsWith('func_') || param.type === 'calc_rand') return false;
  if (param.type === 'function_field_string' || param.type === 'function_field_boolean') {
    return false;
  }
  return (param.params ?? []).every(inertValue);
}

/**
 * The other carrier: a flow block dropped into the value slots of a block that
 * is never meant to run. It runs as the flow block, and the block it rode in on
 * is neither run nor reported.
 *
 * The block around it is whatever the work picked — a hardware block with
 * nothing to drive, but just as often a sound, a dialogue or a move, since any
 * block with a slot carries one. The slots beside it hold whatever the editor
 * put there, usually a number the work never meant.
 */
function carriedTrick(block: RawBlock): 'continue' | 'break' | null {
  if ((block.statements?.length ?? 0) > 0) return null;
  let carried: 'continue' | 'break' | null = null;
  for (const param of block.params ?? []) {
    const trick = isBlock(param) ? pick(LOOP_TRICKS, param.type) : undefined;
    if (trick) {
      carried = trick;
      continue;
    }
    if (!inertValue(param)) return null;
  }
  return carried;
}

export class Codegen {
  private readonly input: CompileInput;
  private readonly varIndex = new Map<string, number>();
  private readonly targetIndex = new Map<string, number>();
  private readonly funcIndex = new Map<string, number>();
  private readonly tableIndex = new Map<string, number>();
  private readonly localVarIds = new Set<string>();
  /** Indexes of the functions in `reportCalls`. */
  private readonly reported = new Set<number>();
  private readonly plans: ScriptPlan[] = [];
  private readonly bodies: string[] = [];
  private readonly functionSources: string[] = [];
  /** Plain bodies of the functions in `direct`, by function index. */
  private readonly directSources = new Map<number, string>();
  /** Functions called as plain javascript, settled before any body is emitted. */
  private direct: Set<number> | null = null;
  /** Set while compiling a plain body: the functions it calls. */
  private directPass: { callees: Set<number> } | null = null;
  readonly unknown = new Map<string, number>();

  /** Names bound inside the function body currently being compiled. */
  private paramSlots: Map<string, number> | null = null;
  private funcLocals: Set<string> | null = null;
  private loopDepth = 0;
  /**
   * One entry per loop being compiled, set when something inside it can start
   * the next round without giving up a frame. Such a loop carries a guard.
   */
  private readonly spinning: boolean[] = [];
  /** Set while compiling a function body; ending the executor jumps to this label. */
  private funcLabel: string | null = null;
  /** `CompileInput.fastCode`. */
  private readonly fast: boolean;
  /** Variables no object owns, which no clone keeps a copy of. */
  private readonly globals = new Set<number>();
  /** `let` binding of each function local in the body being compiled, under `fast`. */
  private localNames: Map<string, string> | null = null;
  /** A local id that a `let` binding cannot stand for; the function keeps `L`. */
  private localsUnsafe = false;
  /** Locals of the current body that may hold numbers in place of integer text. */
  private numeric: Set<string> | null = null;
  /** Globals kept in locals over the loop being compiled. */
  private hoist: { read: Set<number>; written: Set<number>; nullable: Set<number>; arrays: Set<number> } | null = null;
  /** Functions of an accelerator work use javascript's own arithmetic in place of entry's decimal one. */
  private looseWork = false;
  /** The body being compiled is a function of an accelerator work. */
  private loose = false;
  /** Locals of the current body proven to hold numbers. */
  private typed: Set<string> | null = null;

  constructor(input: CompileInput) {
    this.input = input;
    this.fast = Boolean(input.fastCode);
    if (this.fast) this.looseWork = acceleratorWork(input);
    input.variables.forEach((variable, index) => {
      this.varIndex.set(variable.id, index);
      if (!variable.objectId) {
        this.globals.add(index);
      }
    });
    input.objects.forEach((object, index) => {
      this.targetIndex.set(object.id, index);
    });
    (input.tables ?? []).forEach((table, index) => {
      this.tableIndex.set(table.id, index);
    });
    input.functions.forEach((fn, index) => {
      this.funcIndex.set(fn.id, index);
      if (input.reportCalls?.has(fn.id)) this.reported.add(index);
      for (const local of fn.localVariables ?? []) {
        this.localVarIds.add(local.id);
      }
    });
  }

  compile(): CompiledProgram {
    this.compileFunctions();
    this.input.objects.forEach((object, targetIndex) => {
      const script = parseScript(object.script);
      for (const stack of script) {
        const hat = stack[0];
        if (!hat) {
          continue;
        }
        const event = pick(HATS, hat.type);
        if (!event) {
          // Loose stacks and comment-only blocks never run; entry ignores them too.
          continue;
        }
        const filterIndex = pick(HAT_FILTER, hat.type);
        const filter =
          filterIndex === undefined ? null : text(hat.params[filterIndex]);
        const body = this.compileStack(stack.slice(1));
        this.plans.push({
          targetIndex,
          event,
          filter,
          blockId: hat.id,
          index: this.bodies.length,
        });
        this.bodies.push(`function* (e, th) {\n${body}}`);
      }
    });
    return { source: this.emitModule(), plans: this.plans, unknown: this.unknown };
  }

  /**
   * A module whose only script works out one value block and leaves it in
   * `th.state.result`: what an editor shows when a reporter is clicked.
   */
  compileProbe(block: RawBlock): string {
    this.compileFunctions();
    const result = this.value(block);
    this.bodies.push(`function* (e, th) {\n  th.state.result = ${result.code};\n}`);
    return this.emitModule();
  }

  /** A module whose only script runs one stack of blocks, for starting it inside a running work. */
  compileStackProbe(stack: RawBlock[]): string {
    this.compileFunctions();
    this.bodies.push(`function* (e, th) {\n${this.compileStack(stack)}}`);
    return this.emitModule();
  }

  private emitModule(): string {
    const parts: string[] = [];
    parts.push('"use strict";');
    parts.push('const O = R.ops, V = R.variables, T = R.targets, C = R.cast;');
    parts.push('const n = C.num, s = C.str, b = C.bool, nf = C.field;');
    if (this.fast) {
      parts.push(FAST_PRELUDE);
      const refs = [...this.globals].map((index) => `v${index} = V[${index}]`);
      if (refs.length) parts.push(`const ${refs.join(', ')};`);
    }
    parts.push('const F = [], FP = [];');
    this.functionSources.forEach((source, index) => {
      parts.push(`F[${index}] = ${source};`);
    });
    for (const [index, source] of this.directSources) {
      parts.push(`FP[${index}] = ${this.fast ? inlineHelpers(source) : source};`);
    }
    parts.push(`return { scripts: [\n${this.bodies.join(',\n')}\n], functions: F, direct: FP };`);
    return parts.join('\n');
  }

  /** Fills `functionSources`, and `directSources` when direct calls are on. */
  private compileFunctions(): void {
    const functions = this.input.functions;
    if (this.input.directCalls) {
      this.direct = this.settleDirect();
    }
    functions.forEach((fn, index) => {
      if (this.direct?.has(index)) {
        // Callers outside the compiled code still reach the function through `F`.
        this.functionSources.push(`function* (e, th, P) { return FP[${index}](e, th, P); }`);
      } else {
        this.functionSources.push(this.compileFunction(fn));
      }
    });
  }

  /**
   * Functions with no `yield`, no recursion and only such callees, at most
   * `DIRECT_CALL_DEPTH` calls deep.
   */
  private settleDirect(): Set<number> {
    const functions = this.input.functions;
    const unknown = new Map(this.unknown);
    const plain: Array<{ source: string; callees: Set<number> } | null> = functions.map((fn) => {
      const pass = { callees: new Set<number>() };
      this.directPass = pass;
      const source = this.compileFunction(fn, true);
      this.directPass = null;
      return /\byield\b/.test(source) ? null : { source, callees: pass.callees };
    });
    this.unknown.clear();
    for (const [type, count] of unknown) {
      this.unknown.set(type, count);
    }

    // Kahn's order over the call graph: a function settles once every callee
    // has, so members of a cycle and their callers never do.
    const callers = functions.map(() => [] as number[]);
    const waiting = functions.map(() => 0);
    const depth = functions.map(() => 1);
    const ready: number[] = [];
    plain.forEach((entry, index) => {
      if (!entry) {
        return;
      }
      for (const callee of entry.callees) {
        callers[callee]!.push(index);
      }
      waiting[index] = entry.callees.size;
      if (!entry.callees.size) {
        ready.push(index);
      }
    });
    const settled = new Set<number>();
    while (ready.length) {
      const index = ready.pop()!;
      settled.add(index);
      this.directSources.set(index, plain[index]!.source);
      for (const caller of callers[index]!) {
        if (!plain[caller]) {
          continue;
        }
        depth[caller] = Math.max(depth[caller]!, depth[index]! + 1);
        waiting[caller]! -= 1;
        if (waiting[caller] === 0 && depth[caller]! <= DIRECT_CALL_DEPTH) {
          ready.push(caller);
        }
      }
    }
    return settled;
  }

  private compileFunction(fn: FunctionEntry, plain = false): string {
    this.loose = this.looseWork;
    const source = this.functionSource(fn, plain);
    this.loose = false;
    return source;
  }

  private functionSource(fn: FunctionEntry, plain: boolean): string {
    if (this.fast) {
      this.localNames = new Map();
      this.localsUnsafe = false;
      const unknown = new Map(this.unknown);
      const source = this.compileFunctionBody(fn, plain);
      this.localNames = null;
      if (!this.localsUnsafe) {
        return source;
      }
      // A second pass must not count unknown blocks twice.
      this.unknown.clear();
      for (const [type, count] of unknown) {
        this.unknown.set(type, count);
      }
      return this.compileFunctionBody(fn, plain);
    }
    return this.compileFunctionBody(fn, plain);
  }

  private compileFunctionBody(fn: FunctionEntry, plain: boolean): string {
    // Save hooks run before the function's authored statements.
    const saving = saveFunctionKind(functionLabel(fn.content));
    const save = saving === 'wait' ? '  yield* O.saveStoreWait();\n'
      : saving === 'async' ? '  O.saveStore();\n' : '';
    const content = parseScript(fn.content);
    const stack = findFunctionDefine(content);
    const define = stack?.[0];
    if (!define) {
      return plain ? 'function () {}' : 'function* () {}';
    }
    const params = collectParams(define.params[0]);
    this.paramSlots = new Map(params.map((name, index) => [name, index]));
    this.funcLocals = new Set((fn.localVariables ?? []).map((local) => local.id));
    const previousLoopDepth = this.loopDepth;
    this.loopDepth = 0;

    const declared = fn.localVariables ?? [];
    const locals = declared
      .map((local) => `${literal(text(local.id))}: ${literal(local.value ?? 0)}`)
      .join(', ');
    // Declared locals take their bindings first, in order; a repeated id keeps
    // its last value, as the object literal does.
    const initial = new Map<string, string>();
    if (this.localNames) {
      for (const local of declared) {
        this.localName(text(local.id));
        initial.set(text(local.id), literal(local.value ?? 0));
      }
    }
    this.numeric = this.fast ? numericLocals(functionBody(stack!)) : null;
    if (this.numeric) {
      for (const local of declared) {
        const id = text(local.id);
        if (this.numeric.has(id) && CANONICAL_INT.test(String(local.value ?? 0))) {
          initial.set(id, String(Number(local.value ?? 0)));
        }
      }
    }
    this.typed = this.numeric ? typedLocals(functionBody(stack!), this.numeric, initial) : null;
    const previousLabel = this.funcLabel;
    this.funcLabel = 'fn';
    const body = this.compileStack(functionBody(stack!), '    ');
    this.funcLabel = previousLabel;
    const result = define.type === 'function_create_value' ? this.value(define.params[3]) : null;

    // Past the depth limit the call runs nothing and gives no value, which is
    // what the caller sees from entry once its stack has run out.
    let frame = `  const L = {${locals}};\n`;
    if (this.localNames && !this.localsUnsafe) {
      // A local no declaration names reads as `undefined`, as a missing key does.
      const bindings = [...this.localNames].map(([id, name]) => `${name} = ${initial.get(id) ?? 'undefined'}`);
      frame = bindings.length ? `  let ${bindings.join(', ')};\n` : '';
    }
    let source =
      `${plain ? 'function' : 'function*'} (e, th, P) {\n` +
      `  if (th.depth >= ${CALL_DEPTH_LIMIT}) return;\n` +
      `  th.depth += 1;\n` +
      `  try {\n` + save +
      `${frame}  fn: {\n${body}  }\n`;
    if (result) {
      source += `  return ${result.code};\n`;
    }
    source += '  } finally { th.depth -= 1; }\n}';

    this.paramSlots = null;
    this.funcLocals = null;
    this.numeric = null;
    this.typed = null;
    this.loopDepth = previousLoopDepth;
    return source;
  }

  /**
   * Ends the running executor. Inside a function that leaves the caller alive and,
   * for a value function, still evaluates its return expression -- as entry does.
   */
  private endExecutor(): string {
    return this.funcLabel ? `${this.hoist ? `{ ${this.writeBack()}break ${this.funcLabel}; }` : `break ${this.funcLabel};`}` : 'return;';
  }

  /** Puts held globals back, for a jump out of the loop holding them. */
  private writeBack(): string {
    if (!this.hoist) return '';
    return [...this.hoist.written].map((index) => `if (w${index}) svv(v${index}, h${index}); `).join('');
  }

  /**
   * A loop in a plain function whose blocks cannot throw, call out or read a
   * variable behind the compiler's back keeps the globals it uses in locals and
   * writes them back on every way out.
   */
  private hoisted(block: RawBlock, ind: string, compile: () => string): string {
    if (!this.fast || !this.directPass || this.hoist || !this.input.hoistable) {
      return compile();
    }
    const read = new Set<number>();
    const written = new Set<number>();
    const nullable = new Set<number>();
    const listsRead = new Set<number>();
    const listsChanged = new Set<number>();
    const hoistable = this.input.hoistable;
    const pureValue = (param: unknown): boolean => {
      if (!isBlock(param)) return true;
      if (!PURE_VALUES.has(param.type)) return false;
      if (param.type === 'value_of_index_from_list') {
        const index = this.globalRef(param.params[1]);
        if (index !== null) listsRead.add(index);
      }
      if (param.type === 'get_variable') {
        const index = this.globalRef(param.params[0]);
        if (index !== null && hoistable.has(index)) read.add(index);
      }
      return param.params.every(pureValue);
    };
    const pureStack = (stack: RawBlock[] | undefined): boolean => (stack ?? []).every((inner) => {
      if (carriedTrick(inner)) return true;
      if (inner.type === 'wait_until_true' && slotTrick(inner.params[0])) return true;
      if (!PURE_STATEMENTS.has(inner.type)) return false;
      if (inner.type === 'add_value_to_list' || inner.type === 'change_value_list_index') {
        for (const param of inner.params) {
          const index = isBlock(param) ? null : this.globalRef(param);
          if (index !== null) listsChanged.add(index);
        }
      }
      if (inner.type === 'set_variable') {
        const index = this.globalRef(inner.params[0]);
        if (index !== null && hoistable.has(index)) {
          written.add(index);
          const value = inner.params[1];
          if (isBlock(value) && !NON_NULL_VALUES.has(value.type)) nullable.add(index);
        }
      }
      return inner.params.every(pureValue) && (inner.statements ?? []).every(pureStack);
    });
    if (!pureStack([block])) {
      return compile();
    }
    for (const index of written) read.add(index);
    const arrays = new Set([...listsRead].filter((index) => !listsChanged.has(index)));
    if (!read.size && !arrays.size) {
      return compile();
    }
    this.hoist = { read, written, nullable, arrays };
    let body: string;
    try {
      body = compile();
    } finally {
      this.hoist = null;
    }
    const held = [...read].map((index) => {
      return `h${index} = ${nullable.has(index) ? `v${index}.value` : `v${index}.value ?? 0`}`;
    });
    const flags = [...written].map((index) => `w${index} = false`);
    for (const index of arrays) flags.push(`a${index} = v${index}.values`);
    const back = [...written].map((index) => `if (w${index}) svv(v${index}, h${index});`).join(' ');
    return `${ind}{ let ${[...held, ...flags].join(', ')};\n${body}${ind}${back}\n${ind}}\n`;
  }

  private compileStack(blocks: RawBlock[], indent = '  '): string {
    let out = '';
    for (const block of blocks) {
      out += this.statement(block, indent);
    }
    return out;
  }

  // -------------------------------------------------------------------------
  //  Statements
  // -------------------------------------------------------------------------
  private statement(block: RawBlock, ind: string): string {
    const gpu = this.fast ? this.input.gpu?.byBlock.get(block) : undefined;
    if (gpu !== undefined) {
      return this.gpuLoop(gpu, block, ind);
    }
    const sync = this.fast ? this.input.gpu?.syncAt.get(block) : undefined;
    return `${sync === undefined ? '' : `${ind}O.gpuSync(${sync});\n`}${this.plainStatement(block, ind)}`;
  }

  /**
   * A loop the card may run. Once it has, the last round still runs here, which
   * leaves every variable as the whole loop would. The last item of `g` is 1
   * when that round would read lists only the card has; then just the growing
   * variables are brought up to date.
   */
  private gpuLoop(at: number, block: RawBlock, ind: string): string {
    const loop = this.input.gpu!.loops[at]!;
    const deep = `${ind}  `;
    const assign = (growth: Growth, code: string) => (growth.local
      ? `${deep}${this.funcVar(growth.id)} = ${code};\n`
      : `${deep}svv(v${this.varIndex.get(growth.id)}, ${code});\n`);
    const read = (growth: Growth) => (growth.local ? this.funcVar(growth.id) : `v${this.varIndex.get(growth.id)}.value`);
    const starts = loop.growths.map((growth, k) => (growth.entry < 0 ? '' : assign(growth, `g[${k * 2}]`)));
    const turns = loop.growths.map((growth, k) =>
      (growth.inner.length ? assign(growth, `n(${read(growth)}) + g[${k * 2 + 1}]`) : ''));
    const before = this.compileStack(loop.before, deep);
    this.loopDepth += 1;
    this.spinning.push(false);
    const body = this.compileStack(loop.body, `${deep}  `);
    this.spinning.pop();
    this.loopDepth -= 1;
    const after = this.compileStack(loop.after, deep);
    return `${ind}{ const g = O.gpuRun(${at}, [${(loop.direct ?? loop).inputs.map((input) => this.raw(input)).join(', ')}]);\n` +
      `${ind}if (g !== null) {\n${starts.join('')}${before}${turns.join('')}` +
      `${deep}if (g[${loop.growths.length * 2}] === 0) do {\n${body}${deep}} while (false);\n${after}${deep}O.gpuSettle(${at});\n` +
      `${ind}} else {\n${this.plainStatement(block, deep)}${deep}O.gpuCheck(${at});\n${ind}} }\n`;
  }

  private plainStatement(block: RawBlock, ind: string): string {
    const p = block.params;
    const line = (code: string) => `${ind}${code}\n`;

    // Asked before the block's own name, because the carrier is often a block
    // this compiler knows — a sound to play, a move to make over a second. The
    // flow block in its slot runs first and the block itself never does.
    const carried = carriedTrick(block);
    if (carried) {
      return line(this.trickCode(carried));
    }

    switch (block.type) {
      // ----- moving -----
      case 'move_direction':
        return line(`O.moveDirection(e, ${this.num(p[0])});`);
      case 'bounce_wall':
        return line('O.bounceWall(e);');
      case 'move_x':
        return line(`O.moveX(e, ${this.num(p[0])});`);
      case 'move_y':
        return line(`O.moveY(e, ${this.num(p[0])});`);
      case 'move_to_angle':
        return line(`O.moveToAngle(e, ${this.numOf(p[1])}, ${this.numOf(p[0])});`);
      case 'locate_x':
        return line(`O.locateX(e, ${this.num(p[0])});`);
      case 'locate_y':
        return line(`O.locateY(e, ${this.num(p[0])});`);
      case 'locate_xy':
        return line(`O.locateXY(e, ${this.numOf(p[0])}, ${this.numOf(p[1])});`);
      case 'locate':
        return line(`O.locateTo(e, ${this.field(p[0])});`);
      case 'move_xy_time':
        return line(
          `yield* O.moveXYTime(e, ${this.numOf(p[0])}, ${this.numOf(p[1])}, ${this.numOf(p[2])});`,
        );
      case 'locate_xy_time':
        return line(
          `yield* O.locateXYTime(e, ${this.numOf(p[0])}, ${this.numOf(p[1])}, ${this.numOf(p[2])});`,
        );
      case 'locate_object_time':
        return line(`yield* O.locateObjectTime(e, ${this.num(p[0])}, ${this.field(p[1])});`);
      case 'rotate_relative':
        return line(`O.rotateRelative(e, ${this.num(p[0])});`);
      case 'direction_relative':
        return line(`O.directionRelative(e, ${this.num(p[0])});`);
      case 'rotate_absolute':
        return line(`O.rotateAbsolute(e, ${this.num(p[0])});`);
      case 'direction_absolute':
        return line(`O.directionAbsolute(e, ${this.num(p[0])});`);
      case 'rotate_by_time':
        return line(`yield* O.rotateByTime(e, ${this.numOf(p[0])}, ${this.numOf(p[1])});`);
      case 'direction_relative_duration':
        return line(`yield* O.directionByTime(e, ${this.numOf(p[0])}, ${this.numOf(p[1])});`);
      case 'see_angle_object':
        return line(`O.seeAngleObject(e, ${this.field(p[0])});`);

      // ----- looks -----
      case 'show':
        return line('e.setVisible(true);');
      case 'hide':
        return line('e.setVisible(false);');
      case 'dialog':
        return line(`O.dialog(e, ${this.raw(p[0])}, ${this.field(p[1])});`);
      case 'dialog_time':
        return line(`yield* O.dialogTime(e, ${this.raw(p[0])}, ${this.numOf(p[1])}, ${this.field(p[2])});`);
      case 'remove_dialog':
        return line('O.removeDialog(e);');
      case 'change_to_some_shape':
        return line(`O.setPicture(e, ${this.str(p[0])});`);
      case 'change_to_next_shape':
        return line(`O.nextPicture(e, ${this.field(p[0])});`);
      case 'add_effect_amount':
        return line(`O.addEffect(e, ${this.field(p[0])}, ${this.num(p[1])});`);
      case 'change_effect_amount':
        return line(`O.setEffect(e, ${this.field(p[0])}, ${this.num(p[1])});`);
      case 'erase_all_effects':
        return line('e.resetFilter();');
      case 'change_scale_size':
        return line(`e.setSize(e.getSize() + ${this.num(p[0])});`);
      case 'set_scale_size':
        return line(`e.setSize(${this.num(p[0])});`);
      case 'stretch_scale_size':
        return line(`O.stretchSize(e, ${this.raw(p[0])}, ${this.num(p[1])});`);
      case 'reset_scale_size':
        return line('e.resetSize();');

      // ----- legacy names -----
      // Blocks Entry keeps for old works; same behaviour as current blocks, a few with the value direction flipped.
      case 'set_scale_percent':
        return line(`O.setScalePercent(e, ${this.num(p[0])});`);
      case 'change_scale_percent':
        return line(`O.changeScalePercent(e, ${this.num(p[0])});`);
      // `set_effect` `opacity` is opacity, the reverse of transparency.
      case 'set_effect':
      case 'set_entity_effect':
        return line(
          text(p[0]) === 'opacity'
            ? `O.setEffect(e, 'transparency', 100 - ${this.num(p[1])});`
            : `O.setEffect(e, ${this.field(p[0])}, ${this.num(p[1])});`,
        );
      case 'set_effect_amount':
        return line(`O.addEffect(e, ${this.field(p[0])}, ${this.num(p[1])});`);
      case 'reset_project_timer':
        return line("O.timerAction('RESET');");
      case 'flip_x':
        return line('e.setScaleY(-e.getScaleY());');
      case 'flip_y':
        return line('e.setScaleX(-e.getScaleX());');
      case 'change_object_index':
        return line(`O.changeObjectIndex(e, ${this.field(p[0])});`);

      // ----- flow -----
      case 'wait_second':
        return line(`yield* O.waitSecond(${this.num(p[0])});`);
      case 'repeat_basic':
        return this.hoisted(block, ind, () => this.repeatBasic(block, ind));
      case 'repeat_inf':
        return this.hoisted(block, ind, () => this.loop(`while (true) {`, block.statements?.[0] ?? [], ind));
      // The maze lesson's loop never sets entry's `isLooped`, so a round of it costs
      // no frame; the spin guard keeps a body that never breaks from holding the
      // frame for good. An empty body is skipped, as entry's own func skips it.
      case 'ai_repeat_until_reach':
        return block.statements?.[0]?.length
          ? this.loop(`while (true) {`, block.statements[0], ind, true)
          : '';
      case 'repeat_while_true':
        return this.hoisted(block, ind, () => this.repeatWhile(block, ind));
      case '_if':
        return (
          line(`if (${this.bool(p[0])}) {`) +
          this.compileStack(block.statements?.[0] ?? [], `${ind}  `) +
          line('}')
        );
      case 'if_else':
        return (
          line(`if (${this.bool(p[0])}) {`) +
          this.compileStack(block.statements?.[0] ?? [], `${ind}  `) +
          line('} else {') +
          this.compileStack(block.statements?.[1] ?? [], `${ind}  `) +
          line('}')
        );
      case 'wait_until_true': {
        // A flow block in the slot unwinds to the loop and either keeps it
        // running or ends it, both without spending a frame.
        const trick = slotTrick(p[0]);
        if (trick) {
          return line(this.trickCode(trick));
        }
        return line(`while (!(${this.bool(p[0])})) { yield 0; }`);
      }
      case 'stop_repeat':
        return this.loopDepth > 0 ? line('break;') : line(this.endExecutor());
      case 'continue_repeat':
        return this.loopDepth > 0 ? line('{ yield 0; continue; }') : line('yield 0;');
      case 'stop_object':
        return this.stopObject(text(p[0]), ind);
      case 'restart_project':
        return line('O.restart(); O.die();');
      case 'stop_run':
        return line('O.stopRun(); O.die();');
      case 'create_clone':
        return line(`O.createClone(e, ${this.field(p[0])});`);
      // Removing a clone ends every script of that clone, this one included.
      case 'delete_clone':
        return line('if (e.isClone) { e.removeClone(); O.die(); }');
      case 'remove_all_clones':
        return line('O.removeAllClones(e);');

      // ----- events -----
      case 'message_cast':
        return line(`O.castMessage(${this.field(p[0])});`);
      case 'message_cast_wait':
        return line(`yield* O.castMessageWait(${this.field(p[0])});`);
      case 'start_scene':
        return line(`O.startScene(${this.field(p[0])}); O.die();`);
      case 'start_neighbor_scene':
        return line(`O.startNeighborScene(${this.field(p[0])}); O.die();`);
      case 'switch_scope':
        return line(`e = O.entityOf(${this.field(p[0])}) || e;`);

      // ----- variables -----
      case 'set_variable': {
        const index = this.globalRef(p[0]);
        if (index !== null) {
          if (this.hoist?.written.has(index)) {
            return line(`h${index} = ${this.kept(p[1])}; w${index} = true;`);
          }
          if (this.fast) {
            return line(`svv(v${index}, ${this.kept(p[1])});`);
          }
          return line(`sv(${index}, ${this.raw(p[1])});`);
        }
        return line(`O.setVariable(e, ${this.varRef(p[0])}, ${this.raw(p[1])});`);
      }
      case 'change_variable':
        return line(`O.${this.loose ? 'addVariable' : 'changeVariable'}(e, ${this.varRef(p[0])}, ${this.raw(p[1])});`);
      case 'show_variable':
        return line(`O.showVariable(e, ${this.varRef(p[0])}, true);`);
      case 'hide_variable':
        return line(`O.showVariable(e, ${this.varRef(p[0])}, false);`);
      case 'add_value_to_list':
        return line(`O.listAppend(e, ${this.varRef(p[1])}, ${this.kept(p[0])});`);
      case 'remove_value_from_list':
        return line(`O.listRemove(e, ${this.varRef(p[1])}, ${this.raw(p[0])});`);
      case 'insert_value_to_list':
        return line(`O.listInsert(e, ${this.varRef(p[1])}, ${this.raw(p[2])}, ${this.raw(p[0])});`);
      case 'change_value_list_index': {
        const list = this.globalRef(p[0]);
        if (list !== null) {
          return line(`lw(v${list}, e, ${list}, ${this.kept(p[1])}, ${this.kept(p[2])});`);
        }
        return line(`O.listReplace(e, ${this.varRef(p[0])}, ${this.raw(p[1])}, ${this.raw(p[2])});`);
      }
      case 'show_list':
        return line(`O.showVariable(e, ${this.varRef(p[0])}, true);`);
      case 'hide_list':
        return line(`O.showVariable(e, ${this.varRef(p[0])}, false);`);
      case 'ask_and_wait':
        return line(`yield* O.askAndWait(e, ${this.raw(p[0])});`);
      case 'set_visible_answer':
        return line(`O.showAnswer(${this.field(p[0])} !== 'HIDE');`);
      case 'set_func_variable': {
        const value = p[1];
        if (this.numeric?.has(text(p[0])) && !isBlock(value) && CANONICAL_INT.test(String(value))) {
          return line(`${this.funcVar(p[0])} = ${Number(value)};`);
        }
        if (this.numeric?.has(text(p[0])) && isBlock(value) && (value.type === 'number' || value.type === 'text') && CANONICAL_INT.test(text(value.params[0]))) {
          return line(`${this.funcVar(p[0])} = ${Number(text(value.params[0]))};`);
        }
        return line(`${this.funcVar(p[0])} = ${this.kept(p[1])};`);
      }

      // ----- text boxes -----
      case 'text_write':
        return line(`e.setText(${this.str(p[0])});`);
      case 'text_append':
        return line(`e.setText(e.getText() + ${this.str(p[0])});`);
      case 'text_prepend':
        return line(`e.setText(${this.str(p[0])} + e.getText());`);
      case 'text_flush':
        return line("e.setText('');");
      case 'text_change_effect':
        return line(`O.textEffect(e, ${this.field(p[0])}, ${this.field(p[1])});`);
      case 'text_change_font':
        return line(`O.textFont(e, ${this.field(p[0])});`);
      case 'text_change_font_color':
        return line(`O.textColor(e, ${this.str(p[0])});`);
      case 'text_change_bg_color':
        return line(`O.textBgColor(e, ${this.str(p[0])});`);

      // ----- sound -----
      case 'sound_something_with_block':
        return line(`O.playSound(e, ${this.str(p[0])});`);
      case 'sound_something_second_with_block':
        return line(`O.playSound(e, ${this.strOf(p[0])}, 0, ${this.numOf(p[1])});`);
      case 'sound_from_to':
        return line(`O.playSoundRange(e, ${this.strOf(p[0])}, ${this.numOf(p[1])}, ${this.numOf(p[2])});`);
      case 'sound_something_wait_with_block':
        return line(`yield* O.playSoundWait(e, ${this.str(p[0])});`);
      case 'sound_something_second_wait_with_block':
        return line(`yield* O.playSoundWait(e, ${this.strOf(p[0])}, 0, ${this.numOf(p[1])});`);
      case 'sound_from_to_and_wait':
        return line(
          `yield* O.playSoundRangeWait(e, ${this.strOf(p[0])}, ${this.numOf(p[1])}, ${this.numOf(p[2])});`,
        );
      case 'sound_volume_change':
        return line(`O.changeVolume(${this.num(p[0])});`);
      case 'sound_volume_set':
        return line(`O.setVolume(${this.num(p[0])});`);
      case 'sound_speed_change':
        return line(`O.changeSpeed(${this.num(p[0])});`);
      case 'sound_speed_set':
        return line(`O.setSpeed(${this.num(p[0])});`);
      case 'sound_silent_all':
        return line(`O.stopSounds(e, ${this.field(p[0])});`);
      case 'play_bgm':
        return line(`O.playBgm(e, ${this.str(p[0])});`);
      case 'stop_bgm':
        return line('O.stopBgm();');

      // ----- pen -----
      case 'brush_stamp':
        return line('O.stamp(e);');
      case 'start_drawing':
        return line('O.startDrawing(e);');
      case 'stop_drawing':
        return line('O.stopDrawing(e);');
      case 'start_fill':
        return line('O.startFill(e);');
      case 'stop_fill':
        return line('O.stopFill(e);');
      case 'set_color':
        return line(`O.setPenColor(e, ${this.str(p[0])});`);
      case 'set_random_color':
        return line('O.setRandomPenColor(e);');
      case 'set_fill_color':
        return line(`O.setFillColor(e, ${this.str(p[0])});`);
      case 'change_thickness':
        return line(`O.changeThickness(e, ${this.num(p[0])});`);
      case 'set_thickness':
        return line(`O.setThickness(e, ${this.num(p[0])});`);
      case 'change_brush_transparency':
        return line(`O.changePenOpacity(e, ${this.num(p[0])});`);
      case 'set_brush_tranparency':
        return line(`O.setPenOpacity(e, ${this.num(p[0])});`);
      case 'brush_erase_all':
        return line('O.eraseAll(e);');

      // ----- data tables -----
      case 'append_row_to_table':
        return line(`O.tableAppend(${this.tableRef(p[0])}, ${this.str(p[1])});`);
      case 'insert_row_to_table':
        return line(`O.tableInsert(${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.str(p[2])});`);
      case 'delete_row_from_table':
        return line(`O.tableDelete(${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.str(p[2])});`);
      case 'set_value_from_table':
        return line(
          `O.tableSet(${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.raw(p[2])}, ${this.raw(p[3])});`,
        );
      case 'set_value_from_cell':
        return line(`O.tableSetCell(${this.tableRef(p[0])}, ${this.raw(p[1])}, ${this.raw(p[2])});`);
      case 'open_table':
        return line(`O.showTable(${this.tableRef(p[0])});`);
      // Entry does not hold the script here: the window closes itself when the
      // seconds are up and the blocks below run straight away.
      case 'open_table_wait':
        return line(`O.showTable(${this.tableRef(p[0])}, ${this.num(p[1])});`);
      case 'close_table_chart':
        return line('O.closeTable();');
      case 'open_table_chart':
        return line(`O.showChart(${this.tableRef(p[0])}, ${this.num(p[1])});`);
      case 'save_current_table':
        // The save dialog is editor UI; the running work sees nothing.
        return line(comment(block.type));

      // ----- text to speech -----
      case 'read_text':
        return line(`O.speak(e, ${this.str(p[0])});`);
      case 'read_text_wait_with_block':
        return line(`yield* O.speakWait(e, ${this.str(p[0])});`);
      case 'set_tts_property':
        return line(
          `O.setVoice(e, ${this.field(p[0])}, ${this.field(p[1])}, ${this.field(p[2])});`,
        );

      // ----- speech recognition -----
      case 'speech_to_text_convert':
        return line(`yield* O.listen(${this.field(p[0])}, null);`);
      case 'timed_speech_to_text_convert':
        return line(`yield* O.listen(${this.field(p[1])}, ${this.num(p[0])});`);
      case 'set_visible_speech_to_text':
        return line(`O.showStt(${this.field(p[0])} === 'SHOW');`);

      // ----- timer -----
      case 'choose_project_timer_action':
        return line(`O.timerAction(${this.field(p[1])});`);
      case 'set_visible_project_timer':
        return line(`O.showTimer(${this.field(p[1])} === 'SHOW');`);

      default:
        if (block.type.startsWith('func_')) {
          return this.callFunction(block, ind, false).code;
        }
        this.note(block.type);
        return line(comment(block.type));
    }
  }

  /**
   * What a flow block read from a value slot compiles to. Outside a loop entry
   * unwinds the call stack instead: restarting gives the frame up, and ending
   * takes the script with it.
   */
  private trickCode(trick: 'continue' | 'break'): string {
    if (this.loopDepth > 0) {
      if (trick === 'continue' && this.spinning.length) {
        // This round ends without a frame, so the loop around it needs a guard.
        this.spinning[this.spinning.length - 1] = true;
      }
      return trick === 'break' ? 'break;' : 'continue;';
    }
    return trick === 'break' ? this.endExecutor() : 'yield 0;';
  }

  /**
   * The line that keeps a loop which need not yield from holding the frame. It
   * sits at the top of the body so a `continue` cannot slip past it.
   */
  private spinGuard(depth: number, ind: string, counted = false): string {
    const spins = `s${depth}`;
    const mark = `m${depth}`;
    if (this.directPass) {
      return `${ind}  if ((${spins} += 1) >= ${DIRECT_SPIN_LIMIT}) { ${this.writeBack()}throw O.spinOut(); }\n`;
    }
    if (counted) {
      return `${ind}  if ((${spins} += 1) >= ${SPIN_LIMIT}) { ${spins} = 0; yield 0; }\n`;
    }
    return (
      `${ind}  if (${mark} !== O.frame()) { ${mark} = O.frame(); ${spins} = 0; }\n` +
      `${ind}  else if ((${spins} += 1) >= ${SPIN_LIMIT}) { ${spins} = 0; yield 0; ${mark} = O.frame(); }\n`
    );
  }

  /** The frame a loop round ends on; a plain body drops it when the round always jumps first. */
  private loopTail(inner: string, ind: string, counted = -1): string {
    if (this.directPass && /(?:^|\n)\s*(?:continue|break(?: fn)?);\n$/.test(inner)) {
      return '';
    }
    // A counted guard is told of the new frame here: the next round starts it at 0.
    return counted >= 0 && !this.directPass ? `${ind}  s${counted} = -1; yield 0;\n` : `${ind}  yield 0;\n`;
  }

  /**
   * Whether a guarded loop can count rounds instead of reading the frame. With
   * no `yield` in its head or body, only its own guard and tail end a frame; a
   * plain body never reads the frame at all.
   */
  private countedGuard(head: string, inner: string): boolean {
    return this.fast && (Boolean(this.directPass) || (!/\byield\b/.test(head) && !/\byield\b/.test(inner)));
  }

  private repeatBasic(block: RawBlock, ind: string): string {
    const count = this.num(block.params[0]);
    const depth = this.loopDepth;
    const varName = `i${depth}`;
    this.loopDepth += 1;
    this.spinning.push(false);
    const inner = this.compileStack(block.statements?.[0] ?? [], `${ind}  `);
    const spins = this.spinning.pop() ?? false;
    this.loopDepth -= 1;
    const counted = spins && this.countedGuard('', inner);
    const head = !spins ? '' : counted ? `, s${depth} = 0` : `, s${depth} = 0, m${depth} = O.frame()`;
    return (
      `${ind}{ let ${varName} = Math.floor(${count})${head};\n` +
      `${ind}while (${varName} !== 0 && !(${varName} < 0)) { ${varName}--;\n` +
      (spins ? this.spinGuard(depth, ind, counted) : '') +
      inner +
      `${this.loopTail(inner, ind, counted ? depth : -1)}${ind}} }\n`
    );
  }

  private repeatWhile(block: RawBlock, ind: string): string {
    const until = text(block.params[1] ?? 'until') === 'until';
    const condition = until ? `!(${this.bool(block.params[0])})` : this.bool(block.params[0]);
    return this.loop(`while (${condition}) {`, block.statements?.[0] ?? [], ind);
  }

  /** A loop and its body. A round costs a frame unless the body jumps past it. */
  /** `frameless` rounds cost no frame, so the spin guard is what yields. */
  private loop(header: string, body: RawBlock[], ind: string, frameless = false): string {
    const depth = this.loopDepth;
    this.loopDepth += 1;
    this.spinning.push(false);
    const inner = this.compileStack(body, `${ind}  `);
    const spins = (this.spinning.pop() ?? false) || frameless;
    this.loopDepth -= 1;
    if (!spins) {
      const tail = frameless ? '' : this.loopTail(inner, ind);
      return `${ind}${header}\n${inner}${tail}${ind}}\n`;
    }
    const counted = this.countedGuard(header, inner);
    const tail = frameless ? '' : this.loopTail(inner, ind, counted ? depth : -1);
    const marks = counted ? `let s${depth} = 0;` : `let s${depth} = 0, m${depth} = O.frame();`;
    return (
      `${ind}{ ${marks}\n` +
      `${ind}${header}\n${this.spinGuard(depth, ind, counted)}${inner}${tail}${ind}} }\n`
    );
  }

  private stopObject(target: string, ind: string): string {
    const line = (code: string) => `${ind}${code}\n`;
    switch (target) {
      case 'all':
        return line('O.stopAll(); O.die();');
      case 'thisOnly':
        return line('O.stopEntity(e); O.die();');
      case 'thisObject':
        return line('O.stopTarget(e); O.die();');
      // `이 코드 멈추기` ends only the executor it sits in — inside a function
      // that is the function, and the caller carries on. Entry does the same.
      case 'thisThread':
        return line(this.endExecutor());
      case 'otherThread':
        return line('O.stopOtherThreads(e, th);');
      case 'other_objects':
        return line('O.stopOtherTargets(e);');
      default:
        return line(this.endExecutor());
    }
  }

  // -------------------------------------------------------------------------
  //  Values
  // -------------------------------------------------------------------------
  /**
   * `Entry.Scope.getNumberValue` — `parseFloat(v) || 0`. On a value that is
   * already a number that is `v || 0`, which is not nothing: `0 / 0` hands back
   * `NaN`, and the next slot to read it turns it into 0. Dropping the `|| 0`
   * with the conversion would let that `NaN` run on through the rest of the
   * expression, so a number keeps it.
   */
  private num(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      const folded = parseFloat(text(value.constant)) || 0;
      return String(folded);
    }
    if (value.asNum) {
      return value.asNum;
    }
    return value.kind === 'num' ? `(${value.code} || 0)` : `n(${value.code})`;
  }

  /** `Number(x)` rather than `parseFloat(x) || 0` — the timed blocks use this. */
  private numOf(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      return String(number(value.constant));
    }
    return value.kind === 'num' ? value.code : `Number(${value.code})`;
  }

  private str(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      return literal(text(value.constant));
    }
    return value.kind === 'str' ? value.code : `s(${value.code})`;
  }

  private strOf(param: unknown): string {
    return this.str(param);
  }

  private bool(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      return String(Boolean(value.constant));
    }
    return value.kind === 'bool' ? value.code : `b(${value.code})`;
  }

  private raw(param: unknown): string {
    const value = this.value(param);
    return value.code;
  }

  /** A value to keep: in an accelerator work, a constant that reads as a number is kept as one. */
  private kept(param: unknown): string {
    const { code, constant } = this.value(param);
    return this.loose && typeof constant === 'string' && isNumber(constant) && String(Number(constant)) === constant
      ? numberLiteral(Number(constant)) : code;
  }

  /** A dropdown value: always a plain literal in the project file. */
  private field(param: unknown): string {
    if (isBlock(param)) {
      return this.value(param).code;
    }
    return literal(param ?? null);
  }

  private varRef(param: unknown): string {
    const id = text(param);
    const index = this.varIndex.get(id);
    if (index === undefined) {
      this.note(`variable:${id}`);
      return 'null';
    }
    return `${index}`;
  }

  /** Index of a variable no object owns, under `fast`; null for any other. */
  private globalRef(param: unknown): number | null {
    if (!this.fast) {
      return null;
    }
    const index = this.varIndex.get(text(param));
    return index !== undefined && this.globals.has(index) ? index : null;
  }

  /** An operand for `im`·`is`: a constant folds as `num` would; anything else goes raw. */
  private mulOperand(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      return String(parseFloat(text(value.constant)) || 0);
    }
    return value.asNum ?? value.code;
  }

  /** A list index slot; a constant that is not a keyword folds to its `Number`. */
  private listIndex(param: unknown): string {
    const value = this.value(param);
    const constant = value.constant;
    if (typeof constant === 'string' && constant !== 'FIRST' && constant !== 'LAST' && constant !== 'RANDOM') {
      return numberLiteral(number(constant));
    }
    return value.asIndex ?? value.code;
  }

  /** A `PLUS` operand under `fast`: a constant `calcPlus` reads as a number folds to it. */
  private plusOperand(param: unknown): string {
    const value = this.value(param);
    if (typeof value.constant === 'string' && (this.loose ? isLooseNumber : isNumber)(value.constant)) {
      return numberLiteral(numberOf(value.constant));
    }
    return value.code;
  }

  /** A comparison operand under `fast`: a constant `comparable` reads as a number folds to it. */
  private compareOperand(param: unknown): string {
    const value = this.value(param);
    const constant = value.constant;
    if (typeof constant === 'string' && constant.length) {
      const folded = number(constant);
      if (!Number.isNaN(folded)) {
        return numberLiteral(folded);
      }
    }
    return value.code;
  }

  private plus(left: unknown, right: unknown): Value {
    if (this.fast) {
      return { code: `${this.loose ? 'jp' : 'ip'}(${this.plusOperand(left)}, ${this.plusOperand(right)})`, kind: 'any' };
    }
    return { code: `C.calcPlus(${this.raw(left)}, ${this.raw(right)})`, kind: 'any' };
  }

  private comparison(fn: string, left: unknown, right: unknown): Value {
    const fast = this.fast ? pick(FAST_COMPARE, fn) : undefined;
    if (fast && this.typed && this.typedOperand(left) && this.typedOperand(right)) {
      const a = this.compareOperand(left);
      const b = this.compareOperand(right);
      if ((/^l\d+$/.test(a) || NUM_LITERAL.test(a)) && (/^l\d+$/.test(b) || NUM_LITERAL.test(b))) {
        return { code: `(${a} ${CMP_OP[fast]![0]} ${b})`, kind: 'bool' };
      }
    }
    if (fast) {
      return { code: `${fast}(${this.compareOperand(left)}, ${this.compareOperand(right)})`, kind: 'bool' };
    }
    return { code: `C.${fn}(${this.raw(left)}, ${this.raw(right)})`, kind: 'bool' };
  }

  /** A local proven to hold a number, or a number literal. */
  private typedOperand(param: unknown): boolean {
    if (!isBlock(param)) return NUM_LITERAL.test(String(param));
    if (param.type === 'get_func_variable') return this.typed!.has(text(param.params[0]));
    return (param.type === 'number' || param.type === 'text') && NUM_LITERAL.test(text(param.params[0]));
  }

  private tableRef(param: unknown): string {
    const id = text(param);
    const index = this.tableIndex.get(id);
    if (index === undefined) {
      this.note(`table:${id}`);
      return '-1';
    }
    return `${index}`;
  }

  private funcVarKey(param: unknown): string {
    return literal(text(param));
  }

  /** A function local as code: its `let` binding under `fast`, else a key of `L`. */
  private funcVar(param: unknown): string {
    if (this.localNames && !this.localsUnsafe) {
      return this.localName(text(param));
    }
    return `L[${this.funcVarKey(param)}]`;
  }

  /** Binding for a local id; an id `Object.prototype` answers for keeps the object. */
  private localName(id: string): string {
    const names = this.localNames!;
    let name = names.get(id);
    if (name === undefined) {
      if (id in Object.prototype) {
        this.localsUnsafe = true;
      }
      name = `l${names.size}`;
      names.set(id, name);
    }
    return name;
  }

  private value(param: unknown): Value {
    if (!isBlock(param)) {
      if (param === null || param === undefined) {
        return NULL_VALUE;
      }
      return { code: literal(param), kind: typeof param === 'number' ? 'num' : 'any', constant: param as string };
    }
    const block = param;
    const p = block.params;

    switch (block.type) {
      case 'number':
      case 'text':
        return { code: literal(p[0] ?? ''), kind: 'any', constant: (p[0] ?? '') as string };
      case 'angle':
        return { code: String(number(p[0] ?? 0) || 0), kind: 'num', constant: number(p[0] ?? 0) || 0 };
      case 'True':
        return { code: 'true', kind: 'bool', constant: true };
      case 'False':
        return { code: 'false', kind: 'bool', constant: false };
      case 'get_pictures':
      case 'get_sounds':
        return { code: literal(text(p[0])), kind: 'str', constant: text(p[0]) };
      // Table column choice: Entry shows the name and stores the 1-based column number
      // (`get_table_fields.func` returns that number as text).
      case 'get_table_fields':
        return { code: literal(text(p[0])), kind: 'str', constant: text(p[0]) };
      // The colour picker block: `color` fills a brush slot, `text_color` a text
      // slot, and both hold the picked colour in their first param.
      case 'color':
      case 'text_color':
        return { code: literal(text(p[0])), kind: 'str', constant: text(p[0]) };

      case 'calc_basic':
        return this.calcBasic(block);
      case 'calc_rand':
        return { code: `O.random(${this.str(p[1])}, ${this.str(p[3])})`, kind: 'any' };
      case 'calc_operation': {
        const direct = this.fast ? pick(DIRECT_MATH, text(p[3])) : undefined;
        if (direct) {
          return { code: `${direct}(${this.num(p[1])})`, kind: 'num' };
        }
        return { code: `O.mathOp(${this.num(p[1])}, ${this.field(p[3])})`, kind: 'num' };
      }
      case 'quotient_and_mod':
        return {
          code: `O.quotient(${this.num(p[1])}, ${this.num(p[3])}, ${this.field(p[5])})`,
          kind: 'num',
        };
      case 'coordinate_mouse':
        return { code: `O.mouseCoordinate(${this.field(p[1])})`, kind: 'num' };
      case 'coordinate_object':
        return { code: `O.objectProperty(e, ${this.field(p[1])}, ${this.field(p[3])})`, kind: 'any' };
      // ----- legacy names -----
      case 'get_x_coordinate':
        return { code: 'e.getX()', kind: 'num' };
      case 'get_y_coordinate':
        return { code: 'e.getY()', kind: 'num' };
      case 'calc_mod':
        return { code: `(${this.num(p[0])} % ${this.num(p[2])})`, kind: 'num' };
      case 'calc_share':
        return { code: `Math.floor(${this.num(p[0])} / ${this.num(p[2])})`, kind: 'num' };
      // The pre-`calc_basic` operator blocks: one block per operator, operands at 0 and 2.
      case 'calc_plus':
        return this.plus(p[0], p[2]);
      case 'calc_minus':
        if (this.fast) {
          return { code: `${this.loose ? 'js' : 'is'}(${this.mulOperand(p[0])}, ${this.mulOperand(p[2])})`, kind: 'num' };
        }
        return { code: `C.subNum(${this.num(p[0])}, ${this.num(p[2])})`, kind: 'num' };
      case 'calc_times':
        if (this.fast) {
          return { code: `${this.loose ? 'jm' : 'im'}(${this.mulOperand(p[0])}, ${this.mulOperand(p[2])})`, kind: 'num' };
        }
        return { code: `C.mulNum(${this.num(p[0])}, ${this.num(p[2])})`, kind: 'num' };
      case 'calc_divide':
        return this.divide(this.num(p[0]), this.num(p[2]));
      // List-index `첫번째`, `마지막`, `무작위`, resolved from the text in the index slot.
      case 'options_for_list':
        return { code: this.field(p[0]), kind: 'str' };
      case 'distance_something':
        return { code: `O.distanceTo(e, ${this.field(p[1])})`, kind: 'num' };
      case 'get_project_timer_value':
        return { code: 'O.timerValue()', kind: 'num' };
      case 'get_date':
        return { code: `O.dateValue(${this.field(p[1])})`, kind: 'num' };
      case 'get_user_name':
        return { code: 'O.userId()', kind: 'str' };
      case 'get_nickname':
        return { code: 'O.nickname()', kind: 'str' };

      case 'length_of_string':
        return { code: `${this.str(p[1])}.length`, kind: 'num' };
      case 'reverse_of_string':
        return { code: `${this.str(p[1])}.split('').reverse().join('')`, kind: 'str' };
      case 'combine_something':
        return { code: `(${this.str(p[1])} + ${this.str(p[3])})`, kind: 'str' };
      case 'char_at':
        return { code: `O.charAt(${this.str(p[1])}, ${this.num(p[3])})`, kind: 'str' };
      case 'substring':
        return {
          code: `O.substring(${this.str(p[1])}, ${this.num(p[3])}, ${this.num(p[5])})`,
          kind: 'str',
        };
      case 'count_match_string':
        return { code: `(${this.str(p[0])}.split(${this.str(p[2])}).length - 1)`, kind: 'num' };
      case 'index_of_string':
        return { code: `(${this.str(p[1])}.indexOf(${this.str(p[3])}) + 1)`, kind: 'num' };
      case 'replace_string':
        return {
          code: `${this.str(p[1])}.split(${this.str(p[3])}).join(${this.str(p[5])})`,
          kind: 'str',
        };
      case 'change_string_case':
        return { code: `O.changeCase(${this.str(p[1])}, ${this.field(p[3])})`, kind: 'str' };
      case 'change_rgb_to_hex':
        return {
          code: `O.rgbToHex(${this.num(p[0])}, ${this.num(p[1])}, ${this.num(p[2])})`,
          kind: 'str',
        };
      case 'change_hex_to_rgb':
        return { code: `O.hexToRgb(${this.raw(p[0])}, ${this.field(p[1])})`, kind: 'num' };
      case 'get_boolean_value':
        return { code: `(${this.raw(p[0])} ? 'TRUE' : 'FALSE')`, kind: 'str' };
      case 'function_field_string':
      case 'function_field_boolean':
        return this.parked(block);
      case 'get_block_count':
        return { code: '0', kind: 'num', constant: 0 };

      // ----- translate -----
      // Both answer from entry's own service, so the script waits on them the
      // way it waits on a function call.
      case 'get_translated_string':
        return {
          code: `(yield* O.translate(${this.field(p[0])}, ${this.str(p[1])}, ${this.field(p[2])}))`,
          kind: 'str',
        };
      case 'check_language':
        return { code: `(yield* O.detectLanguage(${this.str(p[0])}))`, kind: 'str' };

      // ----- expansion api blocks -----
      case 'get_korea_area_code':
        return { code: `O.koreaAreaCode(${this.field(p[0])}, ${this.field(p[1])})`, kind: 'str' };

      // ----- speech recognition -----
      case 'speech_to_text_get_value':
        return { code: 'O.sttValue()', kind: 'str' };
      case 'get_microphone_volume':
        return { code: '(yield* O.microphoneVolume())', kind: 'num' };
      case 'check_microphone':
        return { code: '(yield* O.hasMicrophone())', kind: 'bool' };

      // ----- judgement -----
      case 'is_clicked':
        return { code: 'O.isClicked()', kind: 'bool' };
      case 'is_object_clicked':
        return { code: 'O.isObjectClicked(e)', kind: 'bool' };
      case 'is_press_some_key':
        return { code: `O.isKeyPressed(${this.field(p[0])})`, kind: 'bool' };
      case 'reach_something':
        return { code: `O.touching(e, ${this.field(p[1])})`, kind: 'bool' };
      case 'is_type':
        return { code: `O.isType(${this.str(p[0])}, ${this.field(p[2])})`, kind: 'bool' };
      case 'boolean_basic_operator':
        return this.compare(block);
      case 'boolean_and_or':
        // Entry reads both sides before combining them, so neither is skipped.
        return {
          code:
            text(p[1] ?? 'AND') === 'AND'
              ? `C.andOf(${this.raw(p[0])}, ${this.raw(p[2])})`
              : `C.orOf(${this.raw(p[0])}, ${this.raw(p[2])})`,
          kind: 'bool',
        };
      // Entry's older and/or pair. Same two-sided read as `boolean_and_or`.
      case 'boolean_and':
        return { code: `C.andOf(${this.raw(p[0])}, ${this.raw(p[2])})`, kind: 'bool' };
      case 'boolean_or':
        return { code: `C.orOf(${this.raw(p[0])}, ${this.raw(p[2])})`, kind: 'bool' };
      // The pre-`boolean_basic_operator` comparisons, same operand slots.
      case 'boolean_equal':
        return this.comparison('cmpEqual', p[0], p[2]);
      case 'boolean_bigger':
        return this.comparison('cmpGreater', p[0], p[2]);
      case 'boolean_smaller':
        return this.comparison('cmpLess', p[0], p[2]);
      case 'boolean_not':
        return { code: `(!${this.bool(p[1])})`, kind: 'bool' };
      case 'is_boost_mode':
        return { code: 'O.isBoostMode()', kind: 'bool' };
      case 'is_current_device_type':
        return { code: `O.isDeviceType(${this.field(p[0])})`, kind: 'bool' };
      case 'is_touch_supported':
        return { code: 'O.isTouchSupported()', kind: 'bool' };

      // ----- variables -----
      case 'get_variable': {
        const index = this.globalRef(p[0]);
        if (index !== null) {
          if (this.hoist?.read.has(index)) {
            if (!this.hoist.nullable.has(index)) return { code: `h${index}`, kind: 'any' };
            return { code: `(h${index} ?? 0)`, kind: 'any' };
          }
          if (this.fast) {
            return { code: `(v${index}.value ?? 0)`, kind: 'any' };
          }
          return { code: `(V[${index}].value ?? 0)`, kind: 'any' };
        }
        return { code: `O.getVariable(e, ${this.varRef(p[0])})`, kind: 'any' };
      }
      case 'value_of_index_from_list': {
        const index = this.globalRef(p[1]);
        if (index !== null) {
          const at = this.listIndex(p[3]);
          if (this.fast && /^(?:l\d+|-?\d+(?:\.\d+)?|[ij]p\(l\d+, -?\d+\))$/.test(at)) {
            if (this.hoist?.arrays.has(index)) return { code: `la(a${index}, e, ${index}, ${at})`, kind: 'any' };
            return { code: `lr(v${index}, e, ${index}, ${at})`, kind: 'any' };
          }
          return { code: `lv(e, ${index}, ${at})`, kind: 'any' };
        }
        return { code: `O.listValue(e, ${this.varRef(p[1])}, ${this.raw(p[3])})`, kind: 'any' };
      }
      case 'length_of_list':
        return { code: `O.listLength(e, ${this.varRef(p[1])})`, kind: 'num' };
      case 'is_included_in_list':
        return { code: `O.listIncludes(e, ${this.varRef(p[1])}, ${this.str(p[3])})`, kind: 'bool' };
      case 'get_canvas_input_value':
        return { code: 'O.answer()', kind: 'any' };
      case 'get_func_variable':
        return { code: this.funcVar(p[0]), kind: 'any' };

      // ----- text boxes -----
      case 'text_read':
        return { code: `O.readText(e, ${this.field(p[0])})`, kind: 'str' };

      // ----- data tables -----
      case 'get_table_count':
        return { code: `O.tableCount(${this.tableRef(p[0])}, ${this.str(p[1])})`, kind: 'num' };
      case 'get_value_from_table': {
        const args = `${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.raw(p[2])}`;
        return {
          code: `O.tableValue(${args})`,
          kind: 'any',
          asNum: this.fast ? `O.tableNumber(${args})` : undefined,
          asIndex: this.fast ? `O.tableIndex(${args})` : undefined,
        };
      }
      case 'get_value_from_last_row':
        return { code: `O.tableLastValue(${this.tableRef(p[0])}, ${this.raw(p[1])})`, kind: 'any' };
      case 'get_value_from_cell':
        return { code: `O.tableCellValue(${this.tableRef(p[0])}, ${this.raw(p[1])})`, kind: 'any' };
      case 'calc_values_from_table':
        return {
          code: `O.tableCalc(${this.tableRef(p[0])}, ${this.raw(p[1])}, ${this.field(p[2])})`,
          kind: 'num',
        };
      case 'get_coefficient':
        return {
          code: `O.tableCoefficient(${this.tableRef(p[0])}, ${this.raw(p[1])}, ${this.raw(p[2])})`,
          kind: 'num',
        };
      case 'get_value_v_lookup':
        return {
          code: `O.tableLookup(${this.tableRef(p[0])}, ${this.raw(p[1])}, ${this.raw(p[2])}, ${this.raw(p[3])})`,
          kind: 'any',
        };

      // ----- sound -----
      case 'get_sound_volume':
        return { code: 'O.volume()', kind: 'num' };
      case 'get_sound_speed':
        return { code: 'O.speed()', kind: 'num' };
      case 'get_sound_duration':
        return { code: `O.soundDuration(e, ${this.field(p[1])})`, kind: 'num' };

      // A fresh scope per read, so it never waits; the scope object reads as true.
      case 'message_cast_wait':
        return { code: `O.raiseMessage(${this.field(p[0])})`, kind: 'any' };

      default: {
        if (block.type.startsWith('func_')) {
          return { code: this.callFunction(block, '', true).code, kind: 'any' };
        }
        // Entry's `/api/expansionBlock/…` blocks wait on the answer like a function call.
        if (EXPANSION_API_BLOCKS.has(block.type)) {
          const args = p.map((param) => (isBlock(param) ? this.raw(param) : literal(param ?? null)));
          return {
            code: `(yield* O.expansion(${literal(block.type)}, [${args.join(', ')}]))`,
            kind: block.type.startsWith('check_') ? 'bool' : 'any',
          };
        }
        const slot = this.paramSlots?.get(block.type);
        if (slot !== undefined) {
          return { code: `P[${slot}]`, kind: 'any' };
        }
        if (RESERVED_PARAM.test(block.type)) {
          return NULL_VALUE;
        }
        this.note(block.type);
        return NULL_VALUE;
      }
    }
  }

  /**
   * A `function_field_*` chain in a value slot. Entry runs each `PARAM` while
   * reading the slot and reads the slot as `undefined`; `NEXT` holds the rest.
   */
  private parked(block: RawBlock): Value {
    let body = '';
    for (let node: unknown = block; isParkedField(node); node = node.params[1]) {
      const inner = node.params[0];
      if (isBlock(inner)) {
        body += this.parkedStatement(inner);
      }
    }
    if (!body) {
      return NULL_VALUE;
    }
    // A frame given up inside the slot needs the generator; otherwise a plain closure.
    return /\byield\b/.test(body)
      ? { code: `(yield* (function* () {\n${body}})())`, kind: 'any' }
      : { code: `(() => {\n${body}})()`, kind: 'any' };
  }

  /** One statement of a parked chain; a value block there is read for nothing. */
  private parkedStatement(inner: RawBlock): string {
    if (
      (inner.statements?.length ?? 0) > 0 ||
      UNPARKABLE_BLOCKS.has(inner.type) ||
      carriedTrick(inner)
    ) {
      this.note(`parked:${inner.type}`);
      return '';
    }
    const seen = this.unknown.get(inner.type) ?? 0;
    const code = this.statement(inner, '  ');
    if ((this.unknown.get(inner.type) ?? 0) === seen) {
      return code;
    }
    // Not a statement this compiler knows: read it as a value.
    if (seen) {
      this.unknown.set(inner.type, seen);
    } else {
      this.unknown.delete(inner.type);
    }
    return `  ${this.value(inner).code};\n`;
  }

  private calcBasic(block: RawBlock): Value {
    const operator = text(block.params[1] ?? 'PLUS');
    const left = block.params[0];
    const right = block.params[2];
    if (operator === 'PLUS') {
      return this.plus(left, right);
    }
    if (operator === 'MULTI' && this.fast) {
      return { code: `${this.loose ? 'jm' : 'im'}(${this.mulOperand(left)}, ${this.mulOperand(right)})`, kind: 'num' };
    }
    if (operator === 'MINUS' && this.fast) {
      return { code: `${this.loose ? 'js' : 'is'}(${this.mulOperand(left)}, ${this.mulOperand(right)})`, kind: 'num' };
    }
    const l = this.num(left);
    const r = this.num(right);
    switch (operator) {
      case 'MINUS':
        return { code: `C.subNum(${l}, ${r})`, kind: 'num' };
      case 'MULTI':
        return { code: `C.mulNum(${l}, ${r})`, kind: 'num' };
      default:
        return this.divide(l, r);
    }
  }

  private divide(left: string, right: string): Value {
    return { code: this.loose ? `(${left} / ${right})` : `C.divNum(${left}, ${right})`, kind: 'num' };
  }

  private compare(block: RawBlock): Value {
    const table: Record<string, string> = {
      EQUAL: 'cmpEqual',
      NOT_EQUAL: 'cmpNotEqual',
      GREATER: 'cmpGreater',
      LESS: 'cmpLess',
      GREATER_OR_EQUAL: 'cmpGreaterEqual',
      LESS_OR_EQUAL: 'cmpLessEqual',
    };
    const fn = pick(table, text(block.params[1] ?? 'EQUAL')) ?? 'cmpEqual';
    return this.comparison(fn, block.params[0], block.params[2]);
  }

  private callFunction(block: RawBlock, ind: string, asValue: boolean): { code: string } {
    const id = block.type.slice('func_'.length);
    const index = this.funcIndex.get(id);
    if (index === undefined) {
      this.note(block.type);
      return { code: asValue ? 'undefined' : `${ind}${comment(`missing ${block.type}`)}\n` };
    }
    // Entry hands the function every slot of the call block in order and the
    // body reads them by declaration index (`register.params[paramMap[type]]`).
    // Dropping empty slots would shift every argument after them.
    const list = `[${block.params.map((param) => this.raw(param)).join(', ')}]`;
    const args = this.reported.has(index) ? `O.funcCall(${literal(id)}, ${list})` : list;
    // A plain function is called directly. Any other call is yielded so the
    // thread runs it on its own stack, which costs no JS stack.
    let call: string;
    if (this.directPass) {
      this.directPass.callees.add(index);
      call = `FP[${index}](e, th, ${args})`;
    } else if (this.direct?.has(index)) {
      call = `FP[${index}](e, th, ${args})`;
    } else {
      call = `(yield F[${index}](e, th, ${args}))`;
    }
    return { code: asValue ? call : `${ind}${call};\n` };
  }

  private note(type: string): void {
    this.unknown.set(type, (this.unknown.get(type) ?? 0) + 1);
  }
}

function parseScript(script: string | RawBlock[][] | undefined): RawBlock[][] {
  if (!script) {
    return [];
  }
  if (typeof script === 'string') {
    if (!script.trim()) {
      return [];
    }
    try {
      return JSON.parse(script) as RawBlock[][];
    } catch {
      return [];
    }
  }
  return script;
}

/** The stack that actually defines a function; comment blocks can precede it. */
function findFunctionDefine(content: RawBlock[][]): RawBlock[] | null {
  for (const stack of content) {
    const first = stack[0];
    if (first && (first.type === 'function_create' || first.type === 'function_create_value')) {
      return stack;
    }
  }
  return null;
}

/**
 * A function's body, in either shape entry hands it over in.
 *
 * `함수 정의하기` is a hat: the body is the rest of its stack, which is what
 * playentry's project data holds and what entry's own runner executes. Saving a
 * work to `.ent` writes the same body nested in the define block's one statement
 * slot instead. Reading only the nested one leaves every function empty on a
 * work loaded from playentry — the blocks are all there, so nothing is reported
 * as missing; the calls simply do nothing.
 */
function functionBody(stack: RawBlock[]): RawBlock[] {
  const nested = stack[0]?.statements?.[0];
  if (nested?.length) {
    return nested;
  }
  return stack.slice(1);
}

/** Walks the label/param chain of a function head, in call order. */
function collectParams(field: unknown): string[] {
  const names: string[] = [];
  let node = field;
  while (isBlock(node)) {
    if (node.type === 'function_field_string' || node.type === 'function_field_boolean') {
      const slot = node.params[0];
      if (isBlock(slot)) {
        names.push(slot.type);
      }
      node = node.params[1];
    } else if (node.type === 'function_field_label') {
      node = node.params[1];
    } else {
      break;
    }
  }
  return names;
}

export { parseScript, findFunctionDefine, functionBody, collectParams, carriedTrick, slotTrick, SPIN_LIMIT };
