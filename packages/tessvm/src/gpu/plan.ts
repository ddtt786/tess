/**
 * @fileoverview Turns the loops of `$GPU` functions into fragment shaders, one
 * fragment per round. A loop, or two nested ones, moves when no round needs
 * another's result: a variable written in the loop is either set before it is
 * read in the round, or grows by the same amount every round, and no list is
 * both read and written.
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
import { isLooseNumber, isNumber } from '../runtime/cast.ts';
import type { Variable } from '../runtime/model.ts';
import { functionLabel } from '../runtime/save.ts';
import { isGpuName } from './names.ts';

/** `inputs[input] * sign`. */
export interface Term {
  input: number;
  sign: 1 | -1;
}

/** Rounds of a loop, worked out from values read as it starts. */
export type Count =
  | { kind: 'times'; times: number }
  | { kind: 'while'; op: string; start: Term[]; limit: number; step: Term[] };

/** A variable that grows by the same amount every round. */
export interface Growth {
  /** The block param that names the variable. */
  id: string;
  local: boolean;
  /** Input with the value at the loop's start; -1 when each outer round sets it anew. */
  entry: number;
  /** Growth over one outer round, apart from the inner rounds in it. */
  outer: Term[];
  inner: Term[];
}

export interface WriteSite {
  /** Position in `GpuLoop.writes`. */
  list: number;
  /** Index as a line over the rounds; null when the shader answers with it. */
  linear: Line | null;
}

/** A value worked out from the inputs as the loop starts; `rounds` stands for the inner rounds. */
export type Sum = number | 'rounds' | { input: number } | { op: '+' | '-' | '*'; a: Sum; b: Sum };

/** `at + outer round * outer + inner round * inner`. */
export interface Line {
  at: Sum;
  outer: Sum;
  inner: Sum;
}

export interface GpuLoop {
  /** Function table index. */
  fn: number;
  /** The shader: GLSL without its version line, or WGSL for a `direct` loop. */
  code: string;
  /** Why WebGL2 cannot run it, or ''. */
  why: string;
  /** The same loop for WebGPU, which writes straight into the lists; null when that one is not possible either. */
  direct: GpuLoop | null;
  /** Values the shader and the counts need, compiled as they stand before the loop. */
  inputs: unknown[];
  outer: Count | null;
  inner: Count;
  growths: Growth[];
  /** Variable table indexes of the lists read and written. */
  reads: number[];
  writes: number[];
  /** Lists each round uses for itself. */
  scratch: number[];
  sites: WriteSite[];
  /** Uses random numbers, so its answer cannot be compared with the processor's. */
  random: boolean;
  before: RawBlock[];
  body: RawBlock[];
  after: RawBlock[];
}

export interface GpuPlan {
  loops: GpuLoop[];
  /** Loop block → position in `loops`. */
  byBlock: Map<RawBlock, number>;
  /** Functions named for the card, by function table index. */
  functions: Set<number>;
  /** Why a loop stays on the processor. */
  rejected: Array<{ fn: number; why: string }>;
  /** WebGL2 cannot run every loop, and WebGPU can. */
  prefersDirect: boolean;
  /** Lists that stay on the card once a loop has written them. */
  resident: Set<number>;
  /** Resident lists that blocks of `$GPU` functions touch outside planned loops. */
  syncs: number[][];
  /** Block → position in `syncs`. */
  syncAt: Map<RawBlock, number>;
}

/** The lists a `direct` loop binds, in order. */
export function directLists(loop: Pick<GpuLoop, 'reads' | 'writes'>): number[] {
  return [...new Set([...loop.reads, ...loop.writes])];
}

/** Uniform slots after the inputs: two per growth, one per list read or used for itself. */
export function uniformCount(loop: Pick<GpuLoop, 'inputs' | 'growths' | 'reads' | 'scratch'>): number {
  return loop.inputs.length + loop.growths.length * 2 + loop.reads.length + loop.scratch.length;
}

const join = (op: '+' | '-' | '*', a: Sum, b: Sum): Sum => {
  if (typeof a === 'number' && typeof b === 'number') return op === '+' ? a + b : op === '-' ? a - b : a * b;
  if (b === 0) return op === '*' ? 0 : a;
  if (a === 0 && op !== '-') return op === '*' ? 0 : b;
  return { op, a, b };
};
const termSum = (terms: Term[]): Sum =>
  terms.reduce<Sum>((total, term) => join(term.sign === 1 ? '+' : '-', total, { input: term.input }), 0);
const flat = (line: Line): boolean => line.outer === 0 && line.inner === 0;

/** Two lines put together; null when the result is no line. */
function joinLines(op: string, a: Line, b: Line): Line | null {
  if (op === 'PLUS' || op === 'MINUS') {
    const sign = op === 'PLUS' ? '+' : '-';
    return { at: join(sign, a.at, b.at), outer: join(sign, a.outer, b.outer), inner: join(sign, a.inner, b.inner) };
  }
  if (op !== 'MULTI' || !(flat(a) || flat(b))) {
    return null;
  }
  const [line, times] = flat(b) ? [a, b.at] : [b, a.at];
  return { at: join('*', line.at, times), outer: join('*', line.outer, times), inner: join('*', line.inner, times) };
}

class Reject extends Error {}

function reject(why: string): never {
  throw new Reject(why);
}

type Kind = 'num' | 'bool';
interface Code {
  code: string;
  kind: Kind;
}
type Slot = 'num' | 'plus' | 'cmp' | 'raw' | 'index' | 'bool';

const LOOPS = new Set(['repeat_basic', 'repeat_while_true', 'repeat_inf']);
const COMPARE: Record<string, string> = {
  EQUAL: '==', NOT_EQUAL: '!=', GREATER: '>', LESS: '<', GREATER_OR_EQUAL: '>=', LESS_OR_EQUAL: '<=',
};
const FLIPPED: Record<string, string> = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const NEGATED: Record<string, string> = { '<': '>=', '>': '<=', '<=': '>', '>=': '<' };

const HELPERS = `
int SPIN = 0;
uint SEED;
const float BIG = 3.0e38;
float dv(float a, float b) { return b == 0.0 ? (a == 0.0 ? 0.0 : (a > 0.0 ? BIG : -BIG)) : a / b; }
float fq(float a, float b) {
  float q = floor(dv(a, b));
  float r = a - q * b;
  if (b > 0.0) { if (r >= b) q += 1.0; else if (r < 0.0) q -= 1.0; }
  else if (b < 0.0) { if (r <= b) q += 1.0; else if (r > 0.0) q -= 1.0; }
  return q;
}
float md(float a, float b) { return b == 0.0 ? 0.0 : a - b * fq(a, b); }
float tm(float a, float b) { float r = md(abs(a), abs(b)); return a < 0.0 ? -r : r; }
float rt(float a) { return a > 0.0 ? sqrt(a) : 0.0; }
float lg(float a) { return a > 0.0 ? log(a) : (a == 0.0 ? -BIG : 0.0); }
float un(float a) { float f = a - floor(a); return a < 0.0 && f != 0.0 ? 1.0 - f : f; }
float dg(float a) { return radians(md(a, 360.0)); }
float asn(float a) { return abs(a) > 1.0 ? 0.0 : degrees(asin(a)); }
float acs(float a) { return abs(a) > 1.0 ? 0.0 : degrees(acos(a)); }
bool an(bool a, bool b) { return a && b; }
bool oo(bool a, bool b) { return a || b; }
float rnd() {
  SEED = SEED * 747796405u + 2891336453u;
  uint w = ((SEED >> ((SEED >> 28u) + 4u)) ^ SEED) * 277803737u;
  return float(((w >> 22u) ^ w) >> 8u) / 16777216.0;
}
float rn(float a, float b, bool f) {
  float lo = min(a, b), hi = max(a, b);
  return f || lo != floor(lo) || hi != floor(hi)
    ? floor((rnd() * (hi - lo) + lo) * 100.0 + 0.5) / 100.0
    : min(hi, floor(rnd() * (hi - lo + 1.0) + lo));
}
`;

const WGSL_HELPERS = `
var<private> SPIN: i32 = 0;
var<private> SEED: u32 = 0u;
const BIG: f32 = 3.0e38;
fn dv(a: f32, b: f32) -> f32 {
  if (b == 0.0) { return select(select(-BIG, BIG, a > 0.0), 0.0, a == 0.0); }
  return a / b;
}
fn fq(a: f32, b: f32) -> f32 {
  var q = floor(dv(a, b));
  let r = a - q * b;
  if (b > 0.0) { if (r >= b) { q += 1.0; } else if (r < 0.0) { q -= 1.0; } }
  else if (b < 0.0) { if (r <= b) { q += 1.0; } else if (r > 0.0) { q -= 1.0; } }
  return q;
}
fn md(a: f32, b: f32) -> f32 { if (b == 0.0) { return 0.0; } return a - b * fq(a, b); }
fn tm(a: f32, b: f32) -> f32 { let r = md(abs(a), abs(b)); return select(r, -r, a < 0.0); }
fn rt(a: f32) -> f32 { if (a > 0.0) { return sqrt(a); } return 0.0; }
fn lg(a: f32) -> f32 { if (a > 0.0) { return log(a); } return select(0.0, -BIG, a == 0.0); }
fn un(a: f32) -> f32 { let f = a - floor(a); return select(f, 1.0 - f, a < 0.0 && f != 0.0); }
fn dg(a: f32) -> f32 { return radians(md(a, 360.0)); }
fn asn(a: f32) -> f32 { if (abs(a) > 1.0) { return 0.0; } return degrees(asin(a)); }
fn acs(a: f32) -> f32 { if (abs(a) > 1.0) { return 0.0; } return degrees(acos(a)); }
fn an(a: bool, b: bool) -> bool { return a && b; }
fn oo(a: bool, b: bool) -> bool { return a || b; }
fn sq(a: f32) -> f32 { return a * a; }
fn rnd() -> f32 {
  SEED = SEED * 747796405u + 2891336453u;
  let w = ((SEED >> ((SEED >> 28u) + 4u)) ^ SEED) * 277803737u;
  return f32(((w >> 22u) ^ w) >> 8u) / 16777216.0;
}
fn rn(a: f32, b: f32, f: bool) -> f32 {
  let lo = min(a, b);
  let hi = max(a, b);
  if (f || lo != floor(lo) || hi != floor(hi)) { return floor((rnd() * (hi - lo) + lo) * 100.0 + 0.5) / 100.0; }
  return min(hi, floor(rnd() * (hi - lo + 1.0) + lo));
}
`;

/** Items a list used only inside one round may have. */
export const MAX_SCRATCH = 256;

/** Rounds of small loops one fragment may spend before it is let go. */
const SPIN_LIMIT = 4_000_000;

function isBlock(value: unknown): value is RawBlock {
  return typeof value === 'object' && value !== null && typeof (value as RawBlock).type === 'string';
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function float(n: number): string {
  if (!Number.isFinite(n) || Math.abs(n) > 3e38) {
    reject(`${n}은 너무 큰 수입니다`);
  }
  const digits = String(n + 0);
  const code = /[.e]/.test(digits) ? digits : `${digits}.0`;
  return n < 0 ? `(${code})` : code;
}

/** A param without the ids and flags the editor keeps on blocks. */
function shape(param: unknown): unknown {
  return isBlock(param) ? [param.type, (param.params ?? []).filter((inner) => inner !== null).map(shape)] : param;
}

function literalOf(param: unknown): string | null {
  if (isBlock(param)) {
    return param.type === 'number' || param.type === 'text' ? text(param.params[0]) : null;
  }
  return text(param);
}

/** A literal read the way the slot holding it reads it. */
function constant(raw: string, slot: Slot): Code {
  if (slot === 'bool') {
    const n = Number(raw);
    return { code: Number.isNaN(n) ? 'true' : String(Boolean(n)), kind: 'bool' };
  }
  if (slot === 'num') {
    return { code: float(parseFloat(raw) || 0), kind: 'num' };
  }
  if (!isLooseNumber(raw)) {
    reject(`글자 "${raw.slice(0, 20)}"`);
  }
  return { code: float(Number(raw)), kind: 'num' };
}

/** What running blocks does to variables. Scalars are keyed `g<index>` and `l<id>`. */
interface Flow {
  /** Read before the blocks set them. */
  needs: Set<string>;
  writes: Set<string>;
  listReads: Set<number>;
  listWrites: Set<number>;
}

interface Callee extends Flow {
  /** Set on every way through the function. */
  sure: Set<string>;
}

const freshFlow = (): Flow => ({
  needs: new Set(), writes: new Set(), listReads: new Set(), listWrites: new Set(),
});

function jumpOf(block: RawBlock): 'continue' | 'break' | null {
  return carriedTrick(block) ?? (block.type === 'wait_until_true' ? slotTrick(block.params[0]) : null) ??
    (block.type === 'stop_repeat' ? 'break' : null);
}

export function planGpu(functions: FunctionEntry[], variables: Variable[], scripts: RawBlock[] = []): GpuPlan {
  const plan: GpuPlan = {
    loops: [], byBlock: new Map(), functions: new Set(), rejected: [],
    prefersDirect: false, resident: new Set(), syncs: [], syncAt: new Map(),
  };
  const varIndex = new Map(variables.map((variable, index) => [variable.id, index]));
  const funcIndex = new Map(functions.map((fn, index) => [fn.id, index]));
  const stacks = new Map<number, RawBlock[] | null>();
  const callees = new Map<number, Callee | 'open'>();

  const stackOf = (index: number): RawBlock[] | null => {
    let stack = stacks.get(index);
    if (stack === undefined) {
      stack = findFunctionDefine(parseScript(functions[index]!.content));
      stacks.set(index, stack);
    }
    return stack;
  };

  const nameOf = (key: string): string => {
    if (key.startsWith('g')) {
      return variables[Number(key.slice(1))]?.name ?? key;
    }
    const id = key.slice(1);
    return functions.flatMap((fn) => fn.localVariables ?? []).find((local) => local.id === id)?.name ?? id;
  };

  function globalOf(param: unknown, list: boolean): number {
    const index = varIndex.get(text(param));
    const variable = index === undefined ? undefined : variables[index];
    if (!variable || variable.isList !== list) {
      return reject('없는 변수나 리스트');
    }
    if (variable.objectId || variable.isSlide || variable.isStored) {
      reject(`'${variable.name}'은 모든 오브젝트에서 사용하는 일반 ${list ? '리스트' : '변수'}가 아닙니다`);
    }
    return index!;
  }

  function targetOf(block: RawBlock): number {
    const target = funcIndex.get(block.type.slice('func_'.length));
    return target === undefined || !stackOf(target) ? reject('없는 함수') : target;
  }

  // -------------------------------------------------------------------------
  //  What blocks read and write
  // -------------------------------------------------------------------------
  function readFlow(param: unknown, flow: Flow, sure: Set<string>): void {
    if (!isBlock(param)) {
      return;
    }
    const read = (key: string) => {
      if (!sure.has(key)) flow.needs.add(key);
    };
    if (param.type === 'get_variable') {
      read(`g${globalOf(param.params[0], false)}`);
      return;
    }
    if (param.type === 'get_func_variable') {
      read(`l${text(param.params[0])}`);
      return;
    }
    if (param.type === 'value_of_index_from_list' || param.type === 'length_of_list') {
      flow.listReads.add(globalOf(param.params[1], true));
    }
    param.params?.forEach((inner) => readFlow(inner, flow, sure));
    if (param.type.startsWith('func_')) {
      callFlow(param, flow, sure);
    }
  }

  function callFlow(block: RawBlock, flow: Flow, sure: Set<string>): void {
    const callee = calleeFlow(targetOf(block));
    callee.needs.forEach((key) => {
      if (!sure.has(key)) flow.needs.add(key);
    });
    callee.writes.forEach((key) => flow.writes.add(key));
    callee.listReads.forEach((list) => flow.listReads.add(list));
    callee.listWrites.forEach((list) => flow.listWrites.add(list));
    callee.sure.forEach((key) => sure.add(key));
  }

  /** Walks a stack, adding what it surely sets to `sure`. True when its end is never reached. */
  function stackFlow(blocks: RawBlock[], flow: Flow, sure: Set<string>, ends: Array<Set<string>>): boolean {
    for (const block of blocks) {
      if (jumpOf(block)) {
        return true;
      }
      const p = block.params;
      const write = (key: string) => {
        flow.writes.add(key);
        sure.add(key);
      };
      switch (block.type) {
        case 'set_variable':
          readFlow(p[1], flow, sure);
          write(`g${globalOf(p[0], false)}`);
          break;
        case 'change_variable': {
          const key = `g${globalOf(p[0], false)}`;
          readFlow(p[1], flow, sure);
          if (!sure.has(key)) flow.needs.add(key);
          write(key);
          break;
        }
        case 'set_func_variable':
          readFlow(p[1], flow, sure);
          write(`l${text(p[0])}`);
          break;
        case 'change_value_list_index':
          readFlow(p[1], flow, sure);
          readFlow(p[2], flow, sure);
          flow.listWrites.add(globalOf(p[0], true));
          break;
        case '_if':
        case 'if_else': {
          readFlow(p[0], flow, sure);
          const sides = [0, 1].map((at) => {
            const own = new Set(sure);
            const dead = stackFlow(block.statements?.[at] ?? [], flow, own, ends);
            return { own, dead };
          });
          const open = sides.filter((side) => !side.dead);
          if (!open.length) {
            return true;
          }
          for (const key of open[0]!.own) {
            if (open.every((side) => side.own.has(key))) sure.add(key);
          }
          break;
        }
        case 'repeat_basic':
        case 'repeat_while_true':
        case 'repeat_inf':
          if (block.type !== 'repeat_inf') readFlow(p[0], flow, sure);
          stackFlow(block.statements?.[0] ?? [], flow, new Set(sure), ends);
          break;
        case 'stop_object':
          if (text(p[0]) === 'thisThread') {
            ends.push(new Set(sure));
            return true;
          }
          return reject('코드 멈추기 블록');
        default:
          if (!block.type.startsWith('func_')) {
            return reject(`${block.type} 블록은 옮길 수 없습니다`);
          }
          readFlow(block, flow, sure);
      }
    }
    return false;
  }

  function calleeFlow(index: number): Callee {
    const known = callees.get(index);
    if (known === 'open') {
      return reject('자기를 다시 부르는 함수');
    }
    if (known) {
      return known;
    }
    callees.set(index, 'open');
    try {
      const stack = stackOf(index)!;
      const flow = freshFlow();
      const sure = new Set((functions[index]!.localVariables ?? []).map((local) => `l${local.id}`));
      const ends: Array<Set<string>> = [];
      const dead = stackFlow(functionBody(stack), flow, sure, ends);
      const exits = dead ? ends : [...ends, sure];
      const all = new Set([...(exits[0] ?? [])].filter((key) => exits.every((exit) => exit.has(key))));
      if (stack[0]!.type === 'function_create_value') {
        readFlow(stack[0]!.params[3], flow, all);
      }
      const globals = (keys: Set<string>) => new Set([...keys].filter((key) => key.startsWith('g')));
      const callee: Callee = {
        ...flow, needs: globals(flow.needs), writes: globals(flow.writes), sure: globals(all),
      };
      callees.set(index, callee);
      return callee;
    } catch (error) {
      callees.delete(index);
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  //  One loop
  // -------------------------------------------------------------------------
  /** The step of `v = v + c`, or null. */
  function stepOf(block: RawBlock): { key: string; param: unknown; sign: 1 | -1 } | null {
    const p = block.params;
    if (block.type === 'change_variable') {
      return { key: `g${globalOf(p[0], false)}`, param: p[1], sign: 1 };
    }
    const local = block.type === 'set_func_variable';
    if (!local && block.type !== 'set_variable') {
      return null;
    }
    const id = text(p[0]);
    const value = p[1];
    if (!isBlock(value)) {
      return null;
    }
    const operator = value.type === 'calc_basic' ? text(value.params[1] ?? 'PLUS')
      : value.type === 'calc_plus' ? 'PLUS' : value.type === 'calc_minus' ? 'MINUS' : '';
    const same = (side: unknown) => isBlock(side) && side.type === (local ? 'get_func_variable' : 'get_variable') &&
      text(side.params[0]) === id;
    const key = local ? `l${id}` : `g${varIndex.get(id)}`;
    if ((operator === 'PLUS' || operator === 'MINUS') && same(value.params[0])) {
      return { key, param: value.params[2], sign: operator === 'PLUS' ? 1 : -1 };
    }
    if (operator === 'PLUS' && same(value.params[2])) {
      return { key, param: value.params[0], sign: 1 };
    }
    return null;
  }

  function planLoop(
    fnIndex: number,
    outerBlock: RawBlock | null,
    before: RawBlock[],
    innerBlock: RawBlock,
    after: RawBlock[],
    direct: boolean,
    seed: unknown[],
  ): GpuLoop {
    const roundBody = (block: RawBlock): RawBlock[] => {
      const body = block.statements?.[0] ?? [];
      const last = body[body.length - 1];
      if (!last || jumpOf(last) !== 'continue') {
        reject('바퀴마다 한 프레임을 쓰는 반복입니다 (끝에 이어 가기가 없음)');
      }
      return body.slice(0, -1);
    };
    const body = roundBody(innerBlock);
    const params = collectParams(stackOf(fnIndex)![0]!.params[0]);

    const inputs: unknown[] = [];
    const inputAt = new Map<string, number>();
    const input = (param: unknown): number => {
      const key = JSON.stringify(shape(param)) ?? 'null';
      let at = inputAt.get(key);
      if (at === undefined) {
        at = inputs.length;
        inputAt.set(key, at);
        inputs.push(param);
      }
      return at;
    };
    seed.forEach(input);
    const scalarInput = (key: string): number =>
      input(key.startsWith('g')
        ? { type: 'get_variable', params: [variables[Number(key.slice(1))]!.id] }
        : { type: 'get_func_variable', params: [key.slice(1)] });

    // What the whole nest writes; anything else keeps the value it has at the start.
    const all = freshFlow();
    const sure = new Set<string>();
    stackFlow(before, all, sure, []);
    const innerFlow = freshFlow();
    const innerSure = new Set<string>();
    if (stackFlow(body, innerFlow, innerSure, [])) {
      reject('반복을 중간에 끝내거나 건너뜁니다');
    }
    innerFlow.needs.forEach((key) => {
      if (!sure.has(key)) all.needs.add(key);
    });
    innerFlow.writes.forEach((key) => all.writes.add(key));
    innerSure.forEach((key) => sure.add(key));
    const beforeLists = all.listWrites.size;
    innerFlow.listReads.forEach((list) => all.listReads.add(list));
    innerFlow.listWrites.forEach((list) => all.listWrites.add(list));
    const tail = freshFlow();
    stackFlow(after, tail, sure, []);
    tail.needs.forEach((key) => all.needs.add(key));
    tail.writes.forEach((key) => all.writes.add(key));
    if (beforeLists || tail.listWrites.size) {
      reject('바깥 반복에서 리스트에 씁니다');
    }
    const beforeFlow = freshFlow();
    stackFlow(before, beforeFlow, new Set(), []);
    for (const list of all.listWrites) {
      if (beforeFlow.listReads.has(list) || tail.listReads.has(list)) {
        reject(`리스트 '${variables[list]!.name}'을 읽으면서 씁니다`);
      }
    }

    /** Whether a value stays the same through the nest. */
    const steady = (param: unknown): boolean => {
      if (!isBlock(param)) {
        return true;
      }
      if (param.type === 'get_variable') {
        return !all.writes.has(`g${globalOf(param.params[0], false)}`);
      }
      if (param.type === 'get_func_variable') {
        return !all.writes.has(`l${text(param.params[0])}`);
      }
      if (param.type.startsWith('func_') || param.type === 'calc_rand') {
        return false;
      }
      if (param.type === 'value_of_index_from_list') {
        return !all.listWrites.has(globalOf(param.params[1], true)) && steady(param.params[3]);
      }
      return (param.params ?? []).every(steady);
    };

    /** The steps of one variable among top-level blocks; null when something else writes it. */
    const stepsIn = (blocks: RawBlock[], key: string): Term[] | null => {
      const terms: Term[] = [];
      for (const block of blocks) {
        const step = stepOf(block);
        if (step?.key === key) {
          if (!steady(step.param)) {
            return null;
          }
          terms.push({ input: input(step.param), sign: step.sign });
          continue;
        }
        const own = freshFlow();
        stackFlow([block], own, new Set(), []);
        if (own.writes.has(key)) {
          return null;
        }
      }
      return terms;
    };

    /** `v < limit` with `v` a variable of the nest, as rounds. */
    const countOf = (block: RawBlock, level: 'outer' | 'inner'): { count: Count; key: string | null } => {
      if (block.type === 'repeat_basic') {
        if (!steady(block.params[0])) {
          reject('도는 횟수가 반복 안에서 바뀝니다');
        }
        return { count: { kind: 'times', times: input(block.params[0]) }, key: null };
      }
      const test = block.params[0];
      if (block.type !== 'repeat_while_true' || !isBlock(test)) {
        return reject('도는 횟수를 미리 알 수 없습니다');
      }
      const legacy: Record<string, string> = { boolean_bigger: 'GREATER', boolean_smaller: 'LESS' };
      const operator = test.type === 'boolean_basic_operator' ? text(test.params[1]) : legacy[test.type] ?? '';
      let op = COMPARE[operator] ?? '';
      if (!FLIPPED[op]) {
        reject('도는 횟수를 미리 알 수 없습니다');
      }
      const keyOf = (side: unknown): string | null => {
        if (!isBlock(side) || steady(side)) return null;
        if (side.type === 'get_variable') return `g${globalOf(side.params[0], false)}`;
        return side.type === 'get_func_variable' ? `l${text(side.params[0])}` : null;
      };
      let key = keyOf(test.params[0]);
      let limit = test.params[2];
      if (key === null) {
        key = keyOf(test.params[2]);
        limit = test.params[0];
        op = FLIPPED[op]!;
      }
      if (key === null || !steady(limit)) {
        return reject('도는 횟수를 미리 알 수 없습니다');
      }
      if (text(block.params[1] ?? 'until') === 'until') {
        op = NEGATED[op]!;
      }
      const inside = stepsIn(body, key);
      const around = [stepsIn(before, key), stepsIn(after, key)];
      let start: Term[];
      let step: Term[];
      if (level === 'outer') {
        if (!inside || inside.length || !around[0] || !around[1]) {
          return reject('도는 횟수를 미리 알 수 없습니다');
        }
        start = [{ input: scalarInput(key), sign: 1 }];
        step = [...around[0], ...around[1]];
      } else {
        if (!inside) {
          return reject('도는 횟수를 미리 알 수 없습니다');
        }
        step = inside;
        // The value the inner loop starts from has to be the same every outer round.
        start = [];
        let known = !outerBlock || !before.concat(after).some((entry) => {
          const own = freshFlow();
          stackFlow([entry], own, new Set(), []);
          return own.writes.has(key!);
        });
        if (known && outerBlock) {
          return reject('안쪽 반복의 시작값이 바깥 바퀴마다 다릅니다');
        }
        if (known) {
          start = [{ input: scalarInput(key), sign: 1 }];
        }
        for (const entry of before) {
          const id = entry.type === 'set_variable' ? `g${varIndex.get(text(entry.params[0]))}`
            : entry.type === 'set_func_variable' ? `l${text(entry.params[0])}` : '';
          if (id === key && steady(entry.params[1])) {
            start = [{ input: input(entry.params[1]), sign: 1 }];
            known = true;
            continue;
          }
          const own = freshFlow();
          stackFlow([entry], own, new Set(), []);
          if (own.writes.has(key)) known = false;
        }
        if (!known) {
          return reject('안쪽 반복의 시작값이 바깥 바퀴마다 다릅니다');
        }
      }
      if (!step.length) {
        return reject('도는 횟수를 미리 알 수 없습니다');
      }
      return { count: { kind: 'while', op, start, limit: input(limit), step }, key };
    };

    if (outerBlock) {
      roundBody(outerBlock);
    }
    const inner = countOf(innerBlock, 'inner');
    const outer = outerBlock ? countOf(outerBlock, 'outer') : null;

    // Values carried from one round to the next have to be plain growth.
    const growths: Growth[] = [];
    const carried = (key: string): never =>
      reject(`변수 '${nameOf(key)}'의 값이 앞 바퀴에서 이어집니다`);
    const outerCarried = new Set([...all.needs].filter((key) => all.writes.has(key)));
    const innerCarried = new Set([...innerFlow.needs].filter((key) => innerFlow.writes.has(key)));
    if (inner.key) innerCarried.add(inner.key);
    if (outer?.key) outerCarried.add(outer.key);
    for (const key of new Set([...outerCarried, ...innerCarried])) {
      const inside = stepsIn(body, key) ?? carried(key);
      let around: Term[] = [];
      if (outerCarried.has(key)) {
        around = [...(stepsIn(before, key) ?? carried(key)), ...(stepsIn(after, key) ?? carried(key))];
      }
      growths.push({
        id: key.startsWith('g') ? variables[Number(key.slice(1))]!.id : key.slice(1),
        local: key.startsWith('l'),
        entry: outerCarried.has(key) ? scalarInput(key) : -1,
        outer: around,
        inner: inside,
      });
    }
    const growthAt = new Map([...new Set([...outerCarried, ...innerCarried])].map((key, at) => [key, at]));

    // -----------------------------------------------------------------------
    //  Shader
    // -----------------------------------------------------------------------
    /** How a list both read and written is used: each round for itself, or its own item only. */
    const isScratch = (list: number): boolean => {
      const found = { reads: [] as unknown[], writes: [] as unknown[] };
      itemIndexes(body, list, found, new Set());
      const shapes = new Set(found.writes.map((index) => JSON.stringify(shape(index))));
      const turns = (value: unknown): boolean => isBlock(value) && (
        (value.type === 'get_variable' && growthAt.has(`g${varIndex.get(text(value.params[0]))}`)) ||
        (value.type === 'get_func_variable' && growthAt.has(`l${text(value.params[0])}`)) ||
        (value.params ?? []).some(turns));
      const turning = [...found.reads, ...found.writes].some(turns);
      if (found.reads.length && !turning) {
        return true;
      }
      return direct && found.reads.every((index) => shapes.has(JSON.stringify(shape(index)))) ? false
        : reject(`리스트 '${variables[list]!.name}'을 읽으면서 씁니다`);
    };
    const scratch = [...all.listWrites].filter((list) => all.listReads.has(list) && isScratch(list));
    const reads = [...all.listReads].filter((list) => !scratch.includes(list));
    const writes = [...all.listWrites].filter((list) => !scratch.includes(list));
    if (!writes.length) {
      reject('결과를 담는 리스트가 없습니다');
    }
    const sites: WriteSite[] = [];
    const scalars = new Set<string>();
    const functionSources = new Map<number, string>();
    let random = false;
    let owner = fnIndex;
    let slots = new Map<string, string>();
    let loopDepth = 0;
    let counter = 0;
    /** Variables that run along a line at this point of the round; null away from its top level. */
    let lines: Map<string, Line> | null = null;

    // Uniforms are laid out once every input is known.
    const uniform = (at: number) => `\u0001${at}\u0001`;
    const lengthOf = (list: number) => `\u0002${[...reads, ...scratch].indexOf(list)}\u0002`;

    const scalar = (key: string): string => {
      if (key.startsWith('l')) {
        const at = (functions[owner]!.localVariables ?? []).findIndex((local) => local.id === key.slice(1));
        if (at < 0) {
          reject('없는 함수 변수');
        }
        if (owner !== fnIndex) {
          return `l${at}`;
        }
        if (all.writes.has(key)) {
          scalars.add(`m${at}`);
          return `m${at}`;
        }
        return uniform(scalarInput(key));
      }
      if (all.writes.has(key)) {
        scalars.add(key);
        return key;
      }
      return uniform(scalarInput(key));
    };

    const num = (param: unknown, slot: Slot = 'num'): string => {
      const made = value(param, slot);
      return made.kind === 'num' ? made.code : reject('판단 값을 수로 씁니다');
    };
    const bool = (param: unknown): string => {
      const made = value(param, 'bool');
      return made.kind === 'bool' ? made.code : `(${made.code} != 0.0)`;
    };

    function basic(operator: string, left: unknown, right: unknown): Code {
      const slot: Slot = operator === 'PLUS' ? 'plus' : 'num';
      const a = num(left, slot);
      const b = num(right, slot);
      const sign: Record<string, string> = { PLUS: '+', MINUS: '-', MULTI: '*' };
      return { code: sign[operator] ? `(${a} ${sign[operator]} ${b})` : `dv(${a}, ${b})`, kind: 'num' };
    }

    function compare(operator: string, left: unknown, right: unknown): Code {
      return { code: `(${num(left, 'cmp')} ${COMPARE[operator] ?? '=='} ${num(right, 'cmp')})`, kind: 'bool' };
    }

    function both(operator: string, left: unknown, right: unknown): Code {
      for (const side of [left, right]) {
        if (literalOf(side) !== null) reject('그리고/또는 칸에 판단이 아닌 값');
      }
      return { code: `${operator === 'AND' ? 'an' : 'oo'}(${bool(left)}, ${bool(right)})`, kind: 'bool' };
    }

    function math(raw: string, param: unknown): Code {
      const name = raw.indexOf('_') > 0 ? raw.split('_')[0]! : raw;
      if (name === 'floor' && isBlock(param) &&
        (param.type === 'calc_divide' || (param.type === 'calc_basic' && text(param.params[1]) === 'DIVIDE'))) {
        return { code: `fq(${num(param.params[0])}, ${num(param.params[2])})`, kind: 'num' };
      }
      const x = num(param);
      const forms: Record<string, string> = {
        floor: `floor(${x})`, ceil: `ceil(${x})`, round: `floor(${x} + 0.5)`, abs: `abs(${x})`,
        root: `rt(${x})`, sin: `sin(dg(${x}))`, cos: `cos(dg(${x}))`, tan: `tan(dg(${x}))`,
        asin: `asn(${x})`, acos: `acs(${x})`, atan: `degrees(atan(${x}))`,
        ln: `lg(${x})`, log: `(lg(${x}) * 0.4342944819)`, unnatural: `un(${x})`,
      };
      if (name === 'square') {
        return { code: `sq(${x})`, kind: 'num' };
      }
      return { code: forms[name] ?? reject(`${name} 계산은 옮길 수 없습니다`), kind: 'num' };
    }

    function value(param: unknown, slot: Slot): Code {
      const literal = literalOf(param);
      if (literal !== null) {
        return constant(literal, slot);
      }
      const block = param as RawBlock;
      const p = block.params;
      switch (block.type) {
        case 'True':
          return { code: 'true', kind: 'bool' };
        case 'False':
          return { code: 'false', kind: 'bool' };
        case 'angle':
          return { code: float(Number(p[0]) || 0), kind: 'num' };
        case 'calc_basic':
          return basic(text(p[1] ?? 'PLUS'), p[0], p[2]);
        case 'calc_plus':
          return basic('PLUS', p[0], p[2]);
        case 'calc_minus':
          return basic('MINUS', p[0], p[2]);
        case 'calc_times':
          return basic('MULTI', p[0], p[2]);
        case 'calc_divide':
          return basic('DIVIDE', p[0], p[2]);
        case 'calc_mod':
          return { code: `tm(${num(p[0])}, ${num(p[2])})`, kind: 'num' };
        case 'calc_share':
          return { code: `fq(${num(p[0])}, ${num(p[2])})`, kind: 'num' };
        case 'quotient_and_mod':
          return {
            code: `${text(p[5] ?? 'QUOTIENT') === 'QUOTIENT' ? 'fq' : 'md'}(${num(p[1])}, ${num(p[3])})`,
            kind: 'num',
          };
        case 'calc_operation':
          return math(text(p[3]), p[1]);
        case 'calc_rand': {
          random = true;
          const decimal = [p[1], p[3]].some((side) => /\d+\.\d+$/.test(literalOf(side) ?? ''));
          return { code: `rn(${num(p[1], 'raw')}, ${num(p[3], 'raw')}, ${decimal})`, kind: 'num' };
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
          return both(text(p[1] ?? 'AND'), p[0], p[2]);
        case 'boolean_and':
          return both('AND', p[0], p[2]);
        case 'boolean_or':
          return both('OR', p[0], p[2]);
        case 'boolean_not':
          return { code: `(!${bool(p[1])})`, kind: 'bool' };
        case 'get_variable':
          return { code: scalar(`g${globalOf(p[0], false)}`), kind: 'num' };
        case 'get_func_variable':
          return { code: scalar(`l${text(p[0])}`), kind: 'num' };
        case 'value_of_index_from_list': {
          const list = globalOf(p[1], true);
          const name = scratch.includes(list) ? `t${scratch.indexOf(list)}` : `r${reads.indexOf(list)}`;
          return { code: `${name}(${num(p[3], 'index')})`, kind: 'num' };
        }
        case 'length_of_list':
          return { code: lengthOf(globalOf(p[1], true)), kind: 'num' };
        default: {
          if (block.type.startsWith('func_')) {
            if (stackOf(targetOf(block))![0]!.type !== 'function_create_value') {
              reject('값을 돌려주지 않는 함수를 값으로 씁니다');
            }
            return { code: call(block), kind: 'num' };
          }
          const slotName = slots.get(block.type);
          if (slotName) {
            return { code: slotName, kind: 'num' };
          }
          if (owner === fnIndex && params.includes(block.type)) {
            return { code: uniform(input({ type: block.type, params: [] })), kind: 'num' };
          }
          return reject(`${block.type} 블록은 옮길 수 없습니다`);
        }
      }
    }

    function call(block: RawBlock): string {
      const target = targetOf(block);
      const names = collectParams(stackOf(target)![0]!.params[0]);
      const args = names.map((_, at) => num(block.params[at], 'raw'));
      if (!direct && [...calleeFlow(target).listWrites].some((list) => writes.includes(list)) && (loopDepth > 0 || functionSources.has(target))) {
        reject('리스트에 쓰는 함수를 한 바퀴에 여러 번 부릅니다');
      }
      if (!functionSources.has(target)) {
        const saved = { owner, slots, loopDepth, lines };
        owner = target;
        slots = new Map(names.map((name, at) => [name, `a${at}`]));
        loopDepth = 0;
        lines = null;
        const stack = stackOf(target)!;
        const isValue = stack[0]!.type === 'function_create_value';
        const answer = isValue ? num(stack[0]!.params[3], 'raw') : '';
        const locals = (functions[target]!.localVariables ?? [])
          .map((local, at) => `  ${direct ? `var l${at}: f32` : `float l${at}`} = ${constant(text(local.value ?? 0), 'raw').code};\n`).join('');
        const code = statements(functionBody(stack), '  ', isValue ? `return ${answer};` : 'return;');
        // Set after the body, so a function comes after everything it calls.
        const head = direct
          ? `fn f${target}(${names.map((_, at) => `a${at}: f32`).join(', ')})${isValue ? ' -> f32' : ''}`
          : `${isValue ? 'float' : 'void'} f${target}(${names.map((_, at) => `float a${at}`).join(', ')})`;
        functionSources.set(target, `${head} {\n${locals}${code}${isValue ? `  return ${answer};\n` : ''}}\n`);
        ({ owner, slots, loopDepth, lines } = saved);
      }
      return `f${target}(${args.join(', ')})`;
    }

    /** A value as a line over the rounds, or null. */
    function lineOf(param: unknown): Line | null {
      const still = (at: Sum): Line => ({ at, outer: 0, inner: 0 });
      const literal = literalOf(param);
      if (literal !== null) {
        return isNumber(literal) ? still(Number(literal)) : null;
      }
      const block = param as RawBlock;
      const operator: Record<string, string> = { calc_plus: 'PLUS', calc_minus: 'MINUS', calc_times: 'MULTI' };
      const op = block.type === 'calc_basic' ? text(block.params[1] ?? 'PLUS') : operator[block.type];
      if (op) {
        const left = lineOf(block.params[0]);
        const right = left && lineOf(block.params[2]);
        return left && right && joinLines(op, left, right);
      }
      const key = block.type === 'get_variable' ? `g${globalOf(block.params[0], false)}`
        : block.type === 'get_func_variable' ? `l${text(block.params[0])}` : null;
      if (key !== null) {
        return all.writes.has(key) ? lines!.get(key) ?? null : still({ input: scalarInput(key) });
      }
      return params.includes(block.type) ? still({ input: input({ type: block.type, params: [] }) }) : null;
    }

    /** Follows a block of the round's top level in `lines`. */
    function followLines(block: RawBlock): void {
      const written = freshFlow();
      stackFlow([block], written, new Set(), []);
      let next: Line | null = null;
      if (block.type === 'set_variable' || block.type === 'set_func_variable') {
        next = lineOf(block.params[1]);
      } else if (block.type === 'change_variable') {
        const held = lines!.get(`g${globalOf(block.params[0], false)}`);
        const step = held && lineOf(block.params[1]);
        next = held && step ? joinLines('PLUS', held, step) : null;
      }
      for (const key of written.writes) {
        if (next) lines!.set(key, next);
        else lines!.delete(key);
      }
    }

    function site(block: RawBlock): string {
      const own = scratch.indexOf(globalOf(block.params[0], true));
      if (own >= 0) {
        return `p${own}(${num(block.params[1], 'index')}, ${num(block.params[2], 'raw')});`;
      }
      if (!direct && loopDepth > 0) {
        reject('한 바퀴 안의 작은 반복에서 리스트에 씁니다');
      }
      const list = writes.indexOf(globalOf(block.params[0], true));
      const stored = num(block.params[2], 'raw');
      const at = sites.length;
      const linear = lines && lineOf(block.params[1]);
      if (direct) {
        if (!linear) {
          return `w${list}(cell(${num(block.params[1], 'index')}), ${stored});`;
        }
        sites.push({ list, linear });
        return `w${list}(I[${at + 1}].x + OI * I[${at + 1}].y + NI * I[${at + 1}].z, ${stored});`;
      }
      sites.push({ list, linear });
      return linear ? `O${at} = ${stored};` : `O${at} = vec2(${num(block.params[1], 'index')}, ${stored});`;
    }

    function statements(blocks: RawBlock[], ind: string, leave: string): string {
      let out = '';
      for (const block of blocks) {
        const p = block.params;
        const jump = jumpOf(block);
        if (jump) {
          if (loopDepth === 0) {
            if (jump === 'continue' || owner === fnIndex) reject('반복을 중간에 끝내거나 건너뜁니다');
            return `${out}${ind}${leave}\n`;
          }
          return `${out}${ind}${jump};\n`;
        }
        switch (block.type) {
          case 'set_variable':
            out += `${ind}${scalar(`g${globalOf(p[0], false)}`)} = ${num(p[1], 'raw')};\n`;
            break;
          case 'change_variable':
            out += `${ind}${scalar(`g${globalOf(p[0], false)}`)} += ${num(p[1], 'plus')};\n`;
            break;
          case 'set_func_variable':
            out += `${ind}${scalar(`l${text(p[0])}`)} = ${num(p[1], 'raw')};\n`;
            break;
          case 'change_value_list_index':
            out += `${ind}${site(block)}\n`;
            break;
          case '_if':
          case 'if_else': {
            const test = bool(p[0]);
            const held: Map<string, Line> | null = lines;
            lines = null;
            out += `${ind}if (${test}) {\n${statements(block.statements?.[0] ?? [], `${ind}  `, leave)}${ind}}`;
            out += block.type === 'if_else'
              ? ` else {\n${statements(block.statements?.[1] ?? [], `${ind}  `, leave)}${ind}}\n` : '\n';
            lines = held;
            break;
          }
          case 'repeat_basic':
          case 'repeat_while_true':
          case 'repeat_inf': {
            const inside = block.statements?.[0] ?? [];
            const last = inside[inside.length - 1];
            if (!last || !jumpOf(last)) {
              reject('바퀴마다 한 프레임을 쓰는 반복입니다 (끝에 이어 가기가 없음)');
            }
            const spin = `n${counter++}`;
            const head = block.type === 'repeat_basic'
              ? `for (${direct ? 'var' : 'float'} ${spin} = floor(${num(p[0])}); ${spin} > 0.0; ${spin} -= 1.0)`
              : block.type === 'repeat_inf' ? 'while (true)'
                : `while (${text(p[1] ?? 'until') === 'until' ? '!' : ''}${bool(p[0])})`;
            const held: Map<string, Line> | null = lines;
            lines = null;
            loopDepth += 1;
            out += `${ind}${head} {\n${ind}  ${direct
              ? `SPIN += 1; if (SPIN > ${SPIN_LIMIT}) { break; }` : `if (++SPIN > ${SPIN_LIMIT}) break;`}\n` +
              `${statements(inside, `${ind}  `, leave)}${ind}}\n`;
            loopDepth -= 1;
            lines = held;
            break;
          }
          case 'stop_object':
            if (text(p[0]) !== 'thisThread' || owner === fnIndex) reject('코드 멈추기 블록');
            return `${out}${ind}${leave}\n`;
          default:
            if (!block.type.startsWith('func_')) {
              reject(`${block.type} 블록은 옮길 수 없습니다`);
            }
            out += `${ind}${call(block)};\n`;
        }
        if (lines) followLines(block);
      }
      return out;
    }

    lines = new Map();
    for (const [key, at] of growthAt) {
      const { entry, outer: around, inner: inside } = growths[at]!;
      if (entry >= 0) {
        lines.set(key, { at: { input: entry }, outer: join('+', termSum(around), join('*', 'rounds', termSum(inside))), inner: 0 });
      }
    }
    const beforeCode = statements(before, '  ', '');
    for (const [key, at] of growthAt) {
      const line = lines.get(key);
      if (line) lines.set(key, { ...line, inner: join('+', line.inner, termSum(growths[at]!.inner)) });
    }
    const bodyCode = statements(body, '  ', '');

    const growthBase = inputs.length;
    const lengthBase = growthBase + growths.length * 2;
    const total = lengthBase + reads.length + scratch.length;
    const slotCode = (at: number) => `U[${at >> 2}].${'xyzw'[at & 3]}`;
    const settle = (code: string) => code
      .replace(/\u0001(\d+)\u0001/g, (_, at: string) => slotCode(Number(at)))
      .replace(/\u0002(\d+)\u0002/g, (_, at: string) => slotCode(lengthBase + Number(at)));

    const keys = [...growthAt.keys()];
    let starts = '';
    let turns = '';
    keys.forEach((key, at) => {
      const growth = growths[at]!;
      if (growth.entry >= 0) {
        starts += `  ${scalar(key)} = ${slotCode(growth.entry)} + o * ${slotCode(growthBase + at * 2)};\n`;
      }
      if (growth.inner.length) {
        turns += `  ${scalar(key)} += n * ${slotCode(growthBase + at * 2 + 1)};\n`;
      }
    });
    const code = direct ? wgsl() : [
      `uniform vec4 U[${Math.max(1, (total + 3) >> 2)}];`,
      // Fragments across, inner rounds, all rounds, random seed.
      'uniform ivec4 SIZE;',
      ...reads.map((_, at) => `uniform highp sampler2D L${at};`),
      ...sites.map((entry, at) => `layout(location = ${at}) out ${entry.linear ? 'float' : 'vec2'} O${at};`),
      HELPERS,
      'float sq(float a) { return a * a; }',
      ...scratch.map((_, at) => `float S${at}[${MAX_SCRATCH}];\n` +
        `bool h${at}(float i) { return i >= 1.0 && i <= ${slotCode(lengthBase + reads.length + at)} && floor(i) == i; }\n` +
        `float t${at}(float i) { return h${at}(i) ? S${at}[int(i) - 1] : 0.0; }\n` +
        `void p${at}(float i, float v) { if (h${at}(i)) S${at}[int(i) - 1] = v; }`),
      ...reads.map((_, at) =>
        `float r${at}(float i) {\n  if (!(i >= 1.0 && i <= ${slotCode(lengthBase + at)}) || floor(i) != i) return 0.0;\n` +
        `  int k = int(i) - 1;\n  return texelFetch(L${at}, ivec2(k & (LIST_WIDTH - 1), k / LIST_WIDTH), 0).r;\n}`),
      ...[...scalars].map((name) => `float ${name} = 0.0;`),
      ...[...functionSources.values()].map(settle),
      'void main() {',
      '  int turn = int(gl_FragCoord.y) * SIZE.x + int(gl_FragCoord.x);',
      ...sites.map((entry, at) => `  O${at} = ${entry.linear ? '0.0' : 'vec2(0.0)'};`),
      '  if (turn >= SIZE.z) return;',
      '  SEED = uint(turn) * 1973u + uint(SIZE.w) * 9277u + 1u;',
      ...scratch.map((_, at) => `  for (int k = 0; k < ${MAX_SCRATCH}; k++) S${at}[k] = 0.0;`),
      '  float o = float(turn / SIZE.y), n = float(turn % SIZE.y);',
      `${starts}${settle(beforeCode)}${turns}${settle(bodyCode)}}`,
    ].join('\n');

    /** The same round as a compute shader. `I`: sizes, then first cell and steps of each site, then list lengths. */
    function wgsl(): string {
      const lists = directLists({ reads, writes });
      const sizes = 1 + sites.length;
      const length = (list: number) => `I[${sizes + (list >> 2)}].${'xyzw'[list & 3]}`;
      return [
        `@group(0) @binding(0) var<uniform> U: array<vec4f, ${Math.max(1, (total + 3) >> 2)}>;`,
        `@group(0) @binding(1) var<uniform> I: array<vec4i, ${sizes + ((lists.length + 3) >> 2)}>;`,
        ...lists.map((list, at) =>
          `@group(0) @binding(${at + 2}) var<storage, ${writes.includes(list) ? 'read_write' : 'read'}> L${at}: array<f32>;`),
        WGSL_HELPERS,
        'var<private> OI: i32;\nvar<private> NI: i32;',
        'fn cell(i: f32) -> i32 { if (floor(i) != i || !(abs(i) < 2.0e9)) { return 0; } return i32(i); }',
        ...reads.map((list, at) => {
          const k = lists.indexOf(list);
          return `fn r${at}(i: f32) -> f32 { let c = cell(i); if (c < 1 || c > ${length(k)}) { return 0.0; } return L${k}[c - 1]; }`;
        }),
        ...writes.map((list, at) => {
          const k = lists.indexOf(list);
          return `fn w${at}(c: i32, v: f32) { if (c >= 1 && c <= ${length(k)}) { L${k}[c - 1] = v; } }`;
        }),
        ...scratch.map((_, at) => `var<private> S${at}: array<f32, ${MAX_SCRATCH}>;\n` +
          `fn h${at}(i: f32) -> bool { return i >= 1.0 && i <= ${slotCode(lengthBase + reads.length + at)} && floor(i) == i; }\n` +
          `fn t${at}(i: f32) -> f32 { if (h${at}(i)) { return S${at}[i32(i) - 1]; } return 0.0; }\n` +
          `fn p${at}(i: f32, v: f32) { if (h${at}(i)) { S${at}[i32(i) - 1] = v; } }`),
        ...[...scalars].map((name) => `var<private> ${name}: f32 = 0.0;`),
        ...[...functionSources.values()].map(settle),
        '@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {',
        '  let turn = i32(id.y) * I[0].x + i32(id.x);',
        '  if (i32(id.x) >= I[0].x || turn >= I[0].z) { return; }',
        '  SEED = u32(turn) * 1973u + u32(I[0].w) * 9277u + 1u;',
        '  OI = turn / I[0].y;\n  NI = turn % I[0].y;\n  let o = f32(OI);\n  let n = f32(NI);',
        `${starts}${settle(beforeCode)}${turns}${settle(bodyCode)}}`,
      ].join('\n');
    }

    return {
      fn: fnIndex, code, why: '', direct: null, inputs, outer: outer?.count ?? null, inner: inner.count,
      growths, reads, writes, scratch, sites, random, before, body, after,
    };
  }

  // -------------------------------------------------------------------------
  //  Every loop of the named functions
  // -------------------------------------------------------------------------
  function planBlock(fn: number, block: RawBlock): void {
    const attempts: Array<(direct: boolean, seed: unknown[]) => GpuLoop> = [];
    const body = block.statements?.[0] ?? [];
    const loops = body.filter((inner) => LOOPS.has(inner.type));
    if (loops.length === 1) {
      const at = body.indexOf(loops[0]!);
      attempts.push((direct, seed) =>
        planLoop(fn, block, body.slice(0, at), loops[0]!, body.slice(at + 1, -1), direct, seed));
    }
    attempts.push((direct, seed) => planLoop(fn, null, [], block, [], direct, seed));
    let why = '';
    for (const attempt of attempts) {
      const run = (direct: boolean, seed: unknown[]): GpuLoop | null => {
        try {
          return attempt(direct, seed);
        } catch (error) {
          if (!(error instanceof Reject)) {
            throw error;
          }
          why ||= error.message;
          return null;
        }
      };
      const drawn = run(false, []);
      // The same inputs come first, so one compiled call serves both.
      const direct = run(true, drawn?.inputs ?? []);
      const loop = drawn ?? direct;
      if (loop) {
        plan.byBlock.set(block, plan.loops.push({ ...loop, why: drawn ? '' : why, direct }) - 1);
        return;
      }
    }
    plan.rejected.push({ fn, why });
  }

  const visit = (fn: number, blocks: RawBlock[]): void => {
    for (const block of blocks) {
      if (LOOPS.has(block.type)) {
        planBlock(fn, block);
      } else {
        block.statements?.forEach((stack) => visit(fn, stack));
      }
    }
  };
  functions.forEach((fn, index) => {
    const stack = isGpuName(functionLabel(fn.content)) ? stackOf(index) : null;
    if (stack) {
      plan.functions.add(index);
      visit(index, functionBody(stack));
    }
  });
  if (plan.loops.length) {
    planResident();
    plan.prefersDirect = plan.loops.every((loop) => loop.direct) && plan.loops.some((loop) => loop.why);
  }
  return plan;

  /** Index slots of one list's item blocks, following calls. */
  function itemIndexes(value: unknown, list: number, found: { reads: unknown[]; writes: unknown[] }, seen: Set<number>): void {
    if (Array.isArray(value)) {
      value.forEach((inner) => itemIndexes(inner, list, found, seen));
      return;
    }
    if (!isBlock(value)) {
      return;
    }
    if (value.type === 'value_of_index_from_list' && varIndex.get(text(value.params[1])) === list) {
      found.reads.push(value.params[3]);
    } else if (value.type === 'change_value_list_index' && varIndex.get(text(value.params[0])) === list) {
      found.writes.push(value.params[1]);
    }
    itemIndexes(value.params, list, found, seen);
    itemIndexes(value.statements, list, found, seen);
    const target = value.type.startsWith('func_') ? funcIndex.get(value.type.slice('func_'.length)) : undefined;
    if (target !== undefined && !seen.has(target)) {
      seen.add(target);
      itemIndexes(stackOf(target), list, found, seen);
    }
  }

  /** Items a value reads or writes in place, following calls; planned loops are left out. */
  function itemUses(value: unknown, uses: { lists: Set<number>; planned: boolean }, seen: Set<number>): void {
    if (Array.isArray(value)) {
      value.forEach((inner) => itemUses(inner, uses, seen));
      return;
    }
    if (!isBlock(value)) {
      return;
    }
    if (plan.byBlock.has(value)) {
      uses.planned = true;
      return;
    }
    const slot = value.type === 'value_of_index_from_list' ? 1 : value.type === 'change_value_list_index' ? 0 : -1;
    const list = slot < 0 ? undefined : varIndex.get(text(value.params[slot]));
    if (list !== undefined) {
      uses.lists.add(list);
    }
    itemUses(value.params, uses, seen);
    itemUses(value.statements, uses, seen);
    const target = value.type.startsWith('func_') ? funcIndex.get(value.type.slice('func_'.length)) : undefined;
    if (target !== undefined && !seen.has(target)) {
      seen.add(target);
      itemUses(stackOf(target), uses, seen);
    }
  }

  function planResident(): void {
    const outside = { lists: new Set<number>(), planned: false };
    itemUses(scripts, outside, new Set());
    variables.forEach((variable, index) => {
      if (!variable.isList || variable.objectId || variable.isStored) {
        return;
      }
      if (isGpuName(variable.name) || (variable.name === '$SCREEN' && !outside.lists.has(index))) {
        plan.resident.add(index);
      }
    });
    const syncStack = (blocks: RawBlock[]): void => {
      for (const block of blocks) {
        if (plan.byBlock.has(block)) {
          continue;
        }
        const whole = { lists: new Set<number>(), planned: false };
        itemUses(block, whole, new Set());
        // A stack that also runs planned loops is taken block by block.
        const split = Boolean(block.statements?.length) && whole.planned;
        const uses = split ? { lists: new Set<number>(), planned: false } : whole;
        if (split) {
          itemUses(block.params, uses, new Set());
          block.statements!.forEach(syncStack);
        }
        const lists = [...uses.lists].filter((list) => plan.resident.has(list));
        if (lists.length) {
          plan.syncAt.set(block, plan.syncs.push(lists) - 1);
        }
      }
    };
    plan.functions.forEach((index) => syncStack(functionBody(stackOf(index)!)));
  }
}
