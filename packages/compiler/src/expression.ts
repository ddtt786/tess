/**
 * @fileoverview Compiles Tess expressions to Entry value blocks.
 * List/string indices, slice and index_of are 1-based in both, so positions pass through
 * (0 when not found; slice includes both ends).
 */
import { KEY_CODES, keyCodeOf } from '@tess/core';
import { didYouMean, orHint } from '@tess/core';
import { requirePowerRefiner, requireStoreFlag } from './runtime.ts';
import { compileParked } from './statement.ts';
import {
  BUILTIN_FUNCTIONS, OPTION_KEYWORDS, STATE_VALUES, STORE_FLAG_ON, isBooleanBlockType,
} from '@tess/core';
import { expansionBlock } from '@tess/core';
import type {
  BinaryNode, CallNode, Expr, IndexNode, Node, UnaryNode,
} from '@tess/parser';
import type { Context } from './context.ts';
import type {
  CompiledFunction, EntryBlock, EntryParam, EntryVariable,
} from './types.ts';

/**
 * Targets `resolveTarget` accepts besides object names.
 * @example
 * const options: TargetOptions = { mouse: true, wall: true };
 */
interface TargetOptions {
  wall?: boolean;
  self?: boolean;
  all?: boolean;
  mouse?: boolean;
}

/** Block types that compile to Entry judgement (boolean) blocks. */
// Literals whose value needs no computation; true in a judgement slot.
const LITERAL_TYPES = new Set(['Number', 'String', 'Color', 'Transparent']);

/**
 * The text `(<판단>의 값)` (get_boolean_value) returns, which `str(판단)` compiles to.
 *
 * @example
 * const trueString = BOOLEAN_TEXT.true; // "TRUE"
 */
export const BOOLEAN_TEXT: Record<string, string> = { true: 'TRUE', false: 'FALSE' };

const COMPARE_OPERATORS: Record<string, string> = {
  '==': 'EQUAL', '!=': 'NOT_EQUAL',
  '>': 'GREATER', '<': 'LESS',
  '>=': 'GREATER_OR_EQUAL', '<=': 'LESS_OR_EQUAL',
};

const ARITHMETIC_OPERATORS: Record<string, string> = { '+': 'PLUS', '-': 'MINUS', '*': 'MULTI', '/': 'DIVIDE' };

/** Unary math functions that map one-to-one to `calc_operation`. */
const MATH_OPERATIONS: Record<string, string> = {
  sin: 'sin', cos: 'cos', tan: 'tan',
  asin: 'asin_radian', acos: 'acos_radian', atan: 'atan_radian',
  ln: 'ln', log10: 'log',
  floor: 'floor', ceil: 'ceil', round: 'round', abs: 'abs',
  factorial: 'factorial',
};

/**
 * `coordinate_object` COORDINATE values for reading another object's properties, including
 * costume number (picture_index) and name (picture_name).
 */
const OBJECT_COORDINATES: Record<string, string> = {
  x: 'x', y: 'y', angle: 'rotation', way: 'direction', size: 'size',
  costume: 'picture_name', costume_number: 'picture_index',
};

/** Read-only global state values usable as bare identifiers. */
const STATE_BLOCKS: Record<string, string> = {
  mouse_down: 'is_clicked',
  clicked: 'is_object_clicked',
  boost_mode: 'is_boost_mode',
  touchable: 'is_touch_supported',
  user_id: 'get_user_name',
  nickname: 'get_nickname',
  timer: 'get_project_timer_value',
  answer: 'get_canvas_input_value',
};

/** `coordinate_object` properties for reading the object's own values as bare identifiers. */
const PROPERTY_COORDINATES: Record<string, string> = {
  x: 'x', y: 'y', angle: 'rotation', way: 'direction', size: 'size',
  costume: 'picture_name', costume_number: 'picture_index',
};

export function isBooleanBlock(node: EntryParam): boolean {
  if (!node || typeof node !== 'object') return false;
  return isBooleanBlockType(String((node as EntryBlock).type));
}

/**
 * Compiles an expression for a judgement slot: true/false become their blocks, other literals true;
 * a computed value goes in the slot itself, where Entry reads it with `getBooleanValue`.
 *
 * @param node - AST node
 * @param ctx - compile context
 * @returns judgement block
 * @example
 * const block = compileBoolean(exprNode, ctx);
 */
export function compileBoolean(node: Expr | null | undefined, ctx: Context): EntryBlock | null {
  if (node?.type === 'Do') return compileParked(node.body, 'boolean', ctx);
  if (node?.type === 'Boolean') return ctx.block(node.value ? 'True' : 'False', [null]);
  if (node && LITERAL_TYPES.has(node.type)) return ctx.block('True', [null]);

  if (node?.type === 'Call' && node.callee === 'bool' && !ctx.functionByName.has('bool')) {
    if (node.arguments.length !== 1) {
      return ctx.error(node, `bool() 는 인자가 1개여야 합니다. (${node.arguments.length}개를 받았습니다)`);
    }
    // Entry reads a value in a judgement slot with `getBooleanValue`.
    return compileAnyValue(node.arguments[0], ctx);
  }

  return compileAnyValue(node, ctx);
}

/**
 * Compiles an expression for a value slot. A judgement goes in as is, so the slot holds
 * true/false; `str(판단)` gives the "TRUE"/"FALSE" text instead.
 *
 * @param node - AST node
 * @param ctx - compile context
 * @returns value block
 * @example
 * const valueBlock = compileValue(exprNode, ctx);
 */
export function compileValue(node: Expr | null | undefined, ctx: Context): EntryBlock | null {
  return compileAnyValue(node, ctx);
}

/**
 * Compiles an expression to its rawest block, value or judgement undecided; used where both fit
 * (e.g. `wait`).
 *
 * @param node - AST node
 * @param ctx - compile context
 * @returns Entry block
 * @example
 * const rawBlock = compileAnyValue(exprNode, ctx);
 */
export function compileAnyValue(node: Expr | null | undefined, ctx: Context): EntryBlock | null {
  if (!node) return null;
  switch (node.type) {
    case 'Number': return ctx.number(node.value);
    case 'String': return ctx.text(node.value);
    case 'Boolean': return ctx.block(node.value ? 'True' : 'False', [null]);
    case 'Color': return ctx.text(node.value);
    case 'Transparent': return ctx.text('transparent');
    case 'Identifier': return compileIdentifier(node, ctx);
    case 'Binary': return compileBinary(node, ctx);
    case 'Unary': return compileUnary(node, ctx);
    case 'Call': return compileCall(node, ctx);
    case 'Index': return compileIndex(node, ctx);
    case 'Do': return compileParked(node.body, 'string', ctx);
    case 'ListLiteral':
      return ctx.error(node, '리스트 리터럴은 list 선언에서만 쓸 수 있습니다.');
    default:
      return ctx.error(node, `표현식 '${node.type}' 은(는) 엔트리 블록으로 바꿀 수 없습니다.`);
  }
}

// ---------------------------------------------------------------------------
//  Identifiers
// ---------------------------------------------------------------------------
function compileIdentifier(node: Node & { name: string }, ctx: Context): EntryBlock | null {
  const { name } = node;

  const found = ctx.lookupVariable(name);
  if (found) {
    if (found.kind === 'ambiguousLocal') return ambiguousLocalError(node, found, ctx);
    if (found.kind === 'param') {
      const type = ctx.funcScope!.params.get(name)!;
      // Boolean parameter blocks carry one empty param in Entry's own output too.
      return ctx.block(type, type.startsWith('booleanParam_') ? [null] : []);
    }
    if (found.kind === 'funcLocal') return ctx.block('get_func_variable', [found.id, null]);
    // Entry keeps variables and lists in separate containers, so a variable
    // block holding a list id finds nothing at run time. Works that renamed a
    // variable into a list still carry such blocks; they compile back as they
    // were, under a warning, rather than failing the whole build.
    if (found.entry.variableType === 'list') {
      ctx.warn(node, `리스트 '${name}' 을(를) 값으로 바로 썼습니다. 실행할 때 값을 찾지 못합니다 — ${name}[i] 처럼 항목을 지정하세요.`);
    }
    return ctx.block('get_variable', [found.entry.id, null]);
  }

  if (name === 'block_count') return ctx.block('get_block_count', ['all']);
  // The save manager sets `@확장프로그램` to 1; read as a judgement, not a value.
  if (name === 'can_save') {
    const flag = requireStoreFlag(ctx);
    return ctx.block('boolean_basic_operator', [
      ctx.block('get_variable', [flag.id, null]),
      'EQUAL',
      ctx.number(STORE_FLAG_ON),
    ]);
  }
  if (STATE_BLOCKS[name]) {
    // Param counts differ per block (Entry block schema).
    const slots: Record<string, number> = { get_nickname: 0, get_user_name: 0, get_project_timer_value: 2 };
    const count = slots[STATE_BLOCKS[name]!] ?? 1;
    return ctx.block(STATE_BLOCKS[name]!, new Array(count).fill(null));
  }
  if (name === 'device') {
    return ctx.error(node, "device 는 홀로 쓸 수 없습니다. device == \"mobile\" 처럼 비교해서 쓰세요.");
  }
  if (PROPERTY_COORDINATES[name]) {
    return ctx.block('coordinate_object', [null, 'self', null, PROPERTY_COORDINATES[name]!]);
  }
  if (name === 'sound_volume') return ctx.block('get_sound_volume', [null]);
  if (name === 'sound_speed') return ctx.block('get_sound_speed', [null]);
  if (OPTION_KEYWORDS.has(name) || STATE_VALUES.has(name)) {
    return ctx.error(node, `'${name}' 은(는) 이 자리에서 값으로 쓸 수 없습니다.`);
  }
  return ctx.error(node, `선언되지 않은 이름 '${name}' 입니다.${didYouMean(name, ctx.knownNames())}`);
}

/**
 * Reports an ambiguous use of a local declared under the same name in several objects.
 *
 * @param node - failing AST node
 * @param found - variable name and owning object names
 * @param ctx - compile context
 * @returns always null; the error goes to the context
 */
export function ambiguousLocalError(node: Node, found: { name: string; owners: string[] }, ctx: Context): null {
  return ctx.error(
    node,
    `'${found.name}' 은(는) ${found.owners.join(', ')} 가 저마다 가진 지역 변수라 어느 것인지 알 수 없습니다. `
    + '이 함수를 그 오브젝트 안에 선언하거나, 값을 매개변수로 전달하세요.',
  );
}

// ---------------------------------------------------------------------------
//  Operators
// ---------------------------------------------------------------------------
function compileBinary(node: BinaryNode, ctx: Context): EntryBlock | null {
  const { operator } = node;

  if (operator === 'and' || operator === 'or') {
    const left = compileBoolean(node.left, ctx);
    const right = compileBoolean(node.right, ctx);
    if (!left || !right) return null;
    return ctx.block('boolean_and_or', [left, operator === 'and' ? 'AND' : 'OR', right]);
  }

  if (COMPARE_OPERATORS[operator]) return compileComparison(node, ctx);

  if (ARITHMETIC_OPERATORS[operator]) {
    const left = compileValue(node.left, ctx);
    const right = compileValue(node.right, ctx);
    if (!left || !right) return null;
    return ctx.block('calc_basic', [left, ARITHMETIC_OPERATORS[operator]!, right]);
  }

  if (operator === '%' || operator === '//') {
    const left = compileValue(node.left, ctx);
    const right = compileValue(node.right, ctx);
    if (!left || !right) return null;
    const action = operator === '%' ? 'MOD' : 'QUOTIENT';
    return ctx.block('quotient_and_mod', [null, left, null, right, null, action]);
  }

  if (operator === '**') return compilePower(node, ctx);

  return ctx.error(node, `연산자 '${operator}' 를 엔트리 블록으로 바꿀 수 없습니다.`);
}

/**
 * Folds an all-constant expression to its value, or null when it has runtime parts
 * (e.g. the exponent in `x ** (1/3)`).
 *
 * @param node - expression node
 * @returns constant, or null
 * @example
 * const result = foldConstant(exprNode); // 1.5 or null
 */
export function foldConstant(node: Expr | null | undefined): number | null {
  if (!node) return null;
  switch (node.type) {
    case 'Number': return node.value;
    case 'Unary': {
      if (node.operator !== '-') return null;
      const value = foldConstant(node.argument);
      return value === null ? null : -value;
    }
    case 'Binary': {
      const left = foldConstant(node.left);
      const right = foldConstant(node.right);
      if (left === null || right === null) return null;
      switch (node.operator) {
        case '+': return left + right;
        case '-': return left - right;
        case '*': return left * right;
        case '/': return right === 0 ? null : left / right;
        case '%': return right === 0 ? null : left % right;
        case '//': return right === 0 ? null : Math.floor(left / right);
        case '**': return left ** right;
        default: return null;
      }
    }
    default: return null;
  }
}

/** Maximum bits of the fractional binary expansion (20 bits ≈ 0.000001). */
const FRACTION_BITS = 20;

/**
 * Expands powers into nested square and root blocks, since Entry has no general power block:
 * the integer part by squaring and multiplying, the fraction by binary expansion into nested roots
 * (0.5, 0.25 exact; repeating fractions cut at 20 bits). Expanded at compile time because Entry loops
 * spend frames.
 *
 * @param node - power binary node
 * @param ctx - compile context
 * @returns expanded power block
 */
function compilePower(node: BinaryNode, ctx: Context): EntryBlock | null {
  const exponent = foldConstant(node.right);
  if (exponent === null) {
    return ctx.error(
      node,
      '거듭제곱의 지수는 숫자로 정해져 있어야 합니다. (엔트리에는 거듭제곱 블록이 없어서 컴파일할 때 펼쳐 넣습니다)',
    );
  }
  return buildPower(node.left, exponent, node, ctx);
}

/**
 * Builds the power block tree; the base is duplicated, so values that change per evaluation
 * (e.g. `random()`) are rejected.
 *
 * @param baseNode - base node
 * @param exponent - exponent value
 * @param node - original node for errors
 * @param ctx - compile context
 * @returns power block
 */
export function buildPower(
  baseNode: Expr,
  exponent: number,
  node: Node,
  ctx: Context,
): EntryBlock | null {
  if (!Number.isFinite(exponent)) return ctx.error(node, '거듭제곱의 지수가 올바르지 않습니다.');
  if (exponent === 0) return ctx.number(1);

  if (exponent < 0) {
    const positive = buildPower(baseNode, -exponent, node, ctx);
    return positive && ctx.block('calc_basic', [ctx.number(1), 'DIVIDE', positive]);
  }

  let uses = 0;
  let failed = false;
  const base = () => {
    uses += 1;
    const compiled = compileValue(baseNode, ctx);
    if (!compiled) failed = true;
    // `failed` is what the caller checks; a placeholder keeps the tree building.
    return compiled ?? ctx.number(1);
  };
  const square = (value: EntryBlock) => ctx.block('calc_operation', [null, value, null, 'square']);
  const root = (value: EntryBlock) => ctx.block('calc_operation', [null, value, null, 'root']);
  const multiply = (left: EntryBlock, right: EntryBlock) => ctx.block('calc_basic', [left, 'MULTI', right]);

  const whole = Math.floor(exponent);
  const { bits, exact } = fractionBits(exponent - whole);
  const wholePart = integerPower(whole, base, square, multiply);
  const fractionPart = fractionPower(bits, 0, base, root, multiply);

  let result = wholePart && fractionPart ? multiply(wholePart, fractionPart) : wholePart ?? fractionPart;

  // If the binary expansion is inexact, Newton correction removes the remainder.
  if (result && !exact) {
    const refiner = requirePowerRefiner(ctx);
    result = ctx.block(`func_${refiner.id}`, [result, base(), ctx.number(exponent)]);
  }

  if (failed) return null;
  if (uses > 1 && containsRandom(baseNode)) {
    return ctx.error(
      node,
      '이 지수는 밑을 여러 번 써야 해서 random() 이 들어간 값에는 쓸 수 없습니다. 변수에 먼저 담아 두고 쓰세요.',
    );
  }

  return result ?? ctx.number(1);
}

/** Integer part as squares and products; null (i.e. 1) for exponent 0. */
function integerPower(
  n: number,
  base: () => EntryBlock,
  square: (value: EntryBlock) => EntryBlock,
  multiply: (left: EntryBlock, right: EntryBlock) => EntryBlock,
): EntryBlock | null {
  if (n <= 0) return null;
  if (n === 1) return base();
  const half = integerPower(Math.floor(n / 2), base, square, multiply)!;
  const squared = square(half);
  return n % 2 === 1 ? multiply(squared, base()) : squared;
}

/** Fraction as nested square roots from its binary expansion; null (= 1) when all bits are 0. */
function fractionPower(
  bits: number[],
  index: number,
  base: () => EntryBlock,
  root: (value: EntryBlock) => EntryBlock,
  multiply: (left: EntryBlock, right: EntryBlock) => EntryBlock,
): EntryBlock | null {
  if (index >= bits.length) return null;
  const rest = fractionPower(bits, index + 1, base, root, multiply);
  let inner = rest;
  if (bits[index] === 1) inner = rest ? multiply(base(), rest) : base();
  return inner ? root(inner) : null;
}

/**
 * Binary digits of a fraction in [0, 1), trailing zeros dropped; `exact` when it terminates in range
 * (e.g. 0.5, 0.25).
 *
 * @param fraction - value in [0, 1)
 * @returns bits and exactness
 * @example
 * const { bits, exact } = fractionBits(0.625); // bits: [1, 0, 1], exact: true
 */
function fractionBits(fraction: number): { bits: number[]; exact: boolean } {
  const bits: number[] = [];
  let rest = fraction;
  while (bits.length < FRACTION_BITS && rest > 0) {
    rest *= 2;
    if (rest >= 1) {
      bits.push(1);
      rest -= 1;
    } else {
      bits.push(0);
    }
  }
  while (bits.length > 0 && bits[bits.length - 1] === 0) bits.pop();
  return { bits, exact: rest === 0 };
}

/** Whether an expression contains parts that differ per evaluation (e.g. random). */
function containsRandom(node: unknown): boolean {
  if (node === null || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(containsRandom);
  const call = node as { type?: string; callee?: string };
  if (call.type === 'Call' && (call.callee === 'random' || call.callee === 'random_color')) return true;
  return Object.entries(node).some(([key, value]) => key !== 'loc' && containsRandom(value));
}

function compileComparison(node: BinaryNode, ctx: Context): EntryBlock | null {
  const operator = COMPARE_OPERATORS[node.operator];

  // type(x) == "ko" | "number" | "en" -> Entry is_type block
  const typeCheck = matchTypeCheck(node);
  if (typeCheck) {
    const value = compileValue(typeCheck.value, ctx);
    if (!value) return null;
    const TYPE_MAP: Record<string, string> = {
      number: 'number',
      숫자: 'number',
      ko: 'ko',
      korean: 'ko',
      hangul: 'ko',
      한글: 'ko',
      en: 'en',
      english: 'en',
      영문: 'en',
      영어: 'en',
      string: 'en',
      문자: 'en',
    };
    const kind = TYPE_MAP[typeCheck.kind];
    if (!kind) {
      return ctx.error(node, `type() 비교값은 "한글", "숫자", "영어"("ko", "number", "en") 중 하나여야 합니다.`);
    }
    const check = ctx.block('is_type', [value, null, kind, null]);
    return node.operator === '==' ? check : ctx.block('boolean_not', [null, check, null]);
  }

  // device == "mobile" -> device judgement block
  const deviceCheck = matchDeviceCheck(node);
  if (deviceCheck) {
    if (!['desktop', 'tablet', 'mobile'].includes(deviceCheck)) {
      return ctx.error(node, `device 는 "desktop", "tablet", "mobile" 하고만 비교할 수 있습니다.`);
    }
    const check = ctx.block('is_current_device_type', [deviceCheck]);
    return node.operator === '==' ? check : ctx.block('boolean_not', [null, check, null]);
  }

  const left = compileValue(node.left, ctx);
  const right = compileValue(node.right, ctx);
  if (!left || !right) return null;
  return ctx.block('boolean_basic_operator', [left, operator, right]);
}

function matchTypeCheck(node: BinaryNode): { value: Expr; kind: string } | null {
  if (node.operator !== '==' && node.operator !== '!=') return null;
  for (const [call, other] of [[node.left, node.right], [node.right, node.left]]) {
    if (call.type === 'Call' && call.callee === 'type' && other.type === 'String') {
      return { value: call.arguments[0], kind: other.value };
    }
  }
  return null;
}

function matchDeviceCheck(node: BinaryNode): string | null {
  if (node.operator !== '==' && node.operator !== '!=') return null;
  for (const [id, other] of [[node.left, node.right], [node.right, node.left]]) {
    if (id.type === 'Identifier' && id.name === 'device' && other.type === 'String') return other.value;
  }
  return null;
}

function compileUnary(node: UnaryNode, ctx: Context): EntryBlock | null {
  if (node.operator === 'not') {
    const value = compileBoolean(node.argument, ctx);
    return value && ctx.block('boolean_not', [null, value, null]);
  }
  // -x: folded for number literals, else 0 - x
  if (node.argument.type === 'Number') return ctx.number(-node.argument.value);
  const value = compileValue(node.argument, ctx);
  return value && ctx.block('calc_basic', [ctx.number(0), 'MINUS', value]);
}

// ---------------------------------------------------------------------------
//  Indexing (lists, strings)
// ---------------------------------------------------------------------------
function compileIndex(node: IndexNode, ctx: Context): EntryBlock | null {
  // On a table, `표[2, "점수"]` reads one cell by row and column, and
  // `표["B2"]` reads it by the spreadsheet-style name Entry shows in its editor.
  const table = node.target.type === 'Identifier' && ctx.tableByName.get(node.target.name);
  if (table) {
    const first = compileValue(node.index, ctx);
    if (!first) return null;
    if (!node.column) return ctx.block('get_value_from_cell', [table.id, first, null]);
    const column = compileValue(node.column, ctx);
    return column === null ? null : ctx.block('get_value_from_table', [table.id, first, column, null]);
  }
  if (node.column) {
    const label = node.target.type === 'Identifier' ? node.target.name : '';
    return ctx.error(node, `'${label}' 은(는) 테이블이 아니라서 [행, 열] 로 읽을 수 없습니다.`);
  }

  const list = resolveList(node.target, ctx);
  const index = compileValue(node.index, ctx);
  if (!index) return null;

  if (list) return ctx.block('value_of_index_from_list', [null, list.id, null, index, null]);

  const target = compileValue(node.target, ctx);
  return target === null ? null : ctx.block('char_at', [null, target, null, index, null]);
}

/**
 * Compiles user function arguments; boolean slots (`name?`) take only judgement blocks via
 * `compileBoolean`, the rest values.
 *
 * @param fn - function metadata
 * @param args - argument expressions
 * @param ctx - compile context
 * @returns param blocks
 */
export function compileCallArguments(
  fn: CompiledFunction,
  args: Expr[],
  ctx: Context,
): Array<EntryBlock | null> {
  return args.map((arg, index) => (fn.booleanParams?.has(fn.params[index]!)
    ? compileBoolean(arg, ctx)
    : compileValue(arg, ctx)));
}

/**
 * Sound name to Entry id, used as a dropdown field value (unlike play sound, `get_sound_duration`
 * takes a field).
 *
 * @param node - string node with the sound name
 * @param ctx - compile context
 * @returns Entry id, the original name, or null
 */
function resolveSoundValue(node: Expr, ctx: Context): string | null {
  if (node.type !== 'String') {
    return ctx.error(node, 'sound_duration() 은 소리 이름을 문자열로 적어야 합니다.');
  }
  const sound = ctx.object?.sounds.get(node.value);
  if (sound) return sound.id;
  // Real ids pinned by force id pass through (same reason as resolveSound).
  if (ctx.forcedResourceIds.has(node.value)) return node.value;
  // A global function has no owner; if only one object has this name, it refers to that sound.
  // A global function has no one object to resolve against. Entry reads this
  // field as id, then name, then index, so leaving the name is what works when
  // several objects — or none yet — carry a sound by that name.
  if (!ctx.object) {
    const found = ctx.lookupObjectResource('sounds', node.value);
    if (found?.kind === 'found') return found.asset.id;
    if (!found) ctx.notice(node, `'${node.value}' 소리가 어느 오브젝트에도 없습니다. 실행할 때 이름으로 찾습니다.`);
    return node.value;
  }
  // Entry reads this field as id, then name, then index, so an unknown name is
  // settled when the block runs — same as the sound slot of a play statement.
  ctx.notice(node, `'${node.value}' 소리가 이 오브젝트에 없습니다. 실행할 때 이름으로 찾습니다.`
    + orHint(node.value, ctx.object?.sounds.keys() ?? [],
      `sound ${node.value} "파일명" 으로 먼저 등록하세요.`));
  return node.value;
}

/** Entry variable entry of the list an identifier names. */
export function resolveList(node: Expr | null | undefined, ctx: Context): EntryVariable | null {
  if (!node || node.type !== 'Identifier') return null;
  const found = ctx.lookupVariable(node.name);
  if (found?.kind === 'variable' && found.entry.variableType === 'list') return found.entry;
  return null;
}

// ---------------------------------------------------------------------------
//  Builtin function calls
// ---------------------------------------------------------------------------
/** Column summaries Entry's table value block can compute. */
const TABLE_CALCULATIONS: Record<string, string> = {
  sum: 'SUM', average: 'AVG', maximum: 'MAX', minimum: 'MIN',
  stdev: 'STDEV', median: 'MEDIAN',
};

/** The table a summary call targets, or an error when it is not a table. */
function tableArgument(node: Expr, callee: string, ctx: Context) {
  const table = node.type === 'Identifier' && ctx.tableByName.get(node.name);
  return table || ctx.error(node, `${callee}() 의 첫 번째 인자는 테이블이어야 합니다.`
    + didYouMean(node.type === 'Identifier' ? node.name : '', ctx.tableByName.keys()));
}

/**
 * Compiles an expansion block call: dropdown slots take string literals, value slots expressions.
 * The module goes to `project.expansionBlocks` so Entry loads it.
 *
 * @param node - call node
 * @param ctx - compile context
 * @returns Entry block
 */
export function compileExpansion(node: CallNode, ctx: Context, statement = false): EntryBlock | null {
  const { callee, arguments: args } = node;
  const { module, slots, ai, kind, indicator } = expansionBlock(callee)!;
  if ((kind === 'statement') !== statement) {
    return ctx.error(node, statement
      ? `${callee}() 는 값을 돌려주는 블록이라 문장으로 쓸 수 없습니다.`
      : `${callee}() 는 문장 블록이라 값 자리에 쓸 수 없습니다.`);
  }
  if (args.length !== slots.length) {
    return ctx.error(node, `${callee}() 는 인자가 ${slots.length}개여야 합니다. (${args.length}개를 받았습니다)`);
  }

  const params = slots.map((slot, index): EntryParam => {
    const argument = args[index]!;
    if (slot === 'value') return compileValue(argument, ctx);
    if (argument.type === 'String') return argument.value;
    if (argument.type === 'Number') return String(argument.value);
    return ctx.error(argument, `${callee}() 의 ${index + 1}번째 칸은 목록에서 고르는 자리라 "..." 로 직접 적어야 합니다.`);
  });
  if (params.some((param) => param === null)) return null;

  (ai ? ctx.aiUtilizeBlocks : ctx.expansionBlocks).add(module);
  return ctx.block(callee, indicator ? [...params, null] : params);
}

function compileCall(node: CallNode, ctx: Context): EntryBlock | null {
  const { callee, arguments: args } = node;
  const arity = (count: number) => {
    if (args.length === count) return true;
    ctx.error(node, `${callee}() 는 인자가 ${count}개여야 합니다. (${args.length}개를 받았습니다)`);
    return false;
  };
  const value = (index: number) => compileValue(args[index], ctx);

  // User functions
  const fn = ctx.functionByName.get(callee);
  if (fn) {
    if (!fn.isValue) {
      // Entry reads value slots before running a block, so functions without return run there too
      // (the cheat of spending a frame inside a value slot); no value is left in the slot.
      ctx.notice(
        node,
        `함수 '${callee}' 는 값을 돌려주지 않습니다. 값 자리에서도 돌기는 하지만 자리에는 아무 값도 남지 않습니다.`,
      );
    }
    if (args.length !== fn.params.length) {
      ctx.error(node, `함수 '${callee}' 는 인자가 ${fn.params.length}개여야 합니다.`);
      return null;
    }
    const params = compileCallArguments(fn, args, ctx);
    if (params.some((p) => p === null)) return null;
    return ctx.block(`func_${fn.id}`, params);
  }

  if (MATH_OPERATIONS[callee]) {
    if (!arity(1)) return null;
    const argument = value(0);
    return argument && ctx.block('calc_operation', [null, argument, null, MATH_OPERATIONS[callee]]);
  }

  switch (callee) {
    case 'log2': {
      // No base-2 log in Entry: ln(x) / ln(2)
      if (!arity(1)) return null;
      const argument = value(0);
      if (!argument) return null;
      return ctx.block('calc_basic', [
        ctx.block('calc_operation', [null, argument, null, 'ln']),
        'DIVIDE',
        ctx.block('calc_operation', [null, ctx.number(2), null, 'ln']),
      ]);
    }

    case 'random': {
      if (!arity(2)) return null;
      const from = value(0);
      const to = value(1);
      return from && to && ctx.block('calc_rand', [null, from, null, to, null]);
    }

    case 'root': {
      // n-th root = x ^ (1/n), with the same exponent rules as **.
      if (!arity(2)) return null;
      const degree = foldConstant(args[1]);
      if (degree === null || degree === 0) {
        return ctx.error(node, 'root(값, n) 의 n 은 0이 아닌 숫자로 정해져 있어야 합니다.');
      }
      return buildPower(args[0], 1 / degree, node, ctx);
    }

    case 'num': {
      // `calc_basic` PLUS keeps a raw judgement as JS true/false, so `+ 0` reads 1 or 0.
      if (!arity(1)) return null;
      const judgement = compileAnyValue(args[0], ctx);
      if (!judgement) return null;
      if (!isBooleanBlock(judgement)) {
        return ctx.error(node, 'num() 은 판단(참/거짓)을 1 과 0 으로 바꿉니다. 판단을 넣어 주세요.');
      }
      return ctx.block('calc_basic', [judgement, 'PLUS', ctx.number(0)]);
    }

    case 'str': {
      // `(<판단>의 값)`: "TRUE" or "FALSE".
      if (!arity(1)) return null;
      const judgement = compileBoolean(args[0], ctx);
      return judgement && ctx.block('get_boolean_value', [judgement]);
    }

    case 'bool': {
      // As a value: `not (not 값)`, which reads the value as a judgement slot does.
      if (!arity(1)) return null;
      const judgement = compileBoolean(node, ctx);
      return judgement && (isBooleanBlock(judgement)
        ? judgement
        : ctx.block('boolean_not', [null, ctx.block('boolean_not', [null, judgement, null]), null]));
    }

    case 'key_down': {
      if (!arity(1)) return null;
      const code = literalKeyCode(args[0], ctx, node);
      return code === null ? null : ctx.block('is_press_some_key', [code, null]);
    }

    case 'touching': {
      if (!arity(1)) return null;
      const target = resolveTarget(args[0], ctx, { wall: true });
      return target === null ? null : ctx.block('reach_something', [null, target, null]);
    }

    case 'type':
      return ctx.error(node, 'type() 은 == "number", == "ko", == "en" 처럼 비교해서만 쓸 수 있습니다.');

    case 'distance': {
      if (!arity(1)) return null;
      const target = resolveTarget(args[0], ctx, { mouse: true });
      return target === null ? null : ctx.block('distance_something', [null, target, null]);
    }

    case 'x': case 'y': case 'angle': case 'way': case 'size':
    case 'costume': case 'costume_number': {
      if (!arity(1)) return null;
      const coordinate = OBJECT_COORDINATES[callee];
      if (args[0].type === 'String' && args[0].value === 'mouse') {
        if (callee !== 'x' && callee !== 'y') {
          return ctx.error(node, `마우스는 x(), y() 만 조회할 수 있습니다.`);
        }
        return ctx.block('coordinate_mouse', [null, coordinate, null]);
      }
      const target = resolveTarget(args[0], ctx, { self: true });
      return target === null ? null : ctx.block('coordinate_object', [null, target, null, coordinate]);
    }

    case 'text_content': {
      if (!arity(1)) return null;
      const target = resolveTarget(args[0], ctx, { self: true });
      return target === null ? null : ctx.block('text_read', [target, null]);
    }

    case 'block_count': {
      if (!arity(1)) return null;
      const target = resolveTarget(args[0], ctx, { self: true, all: true });
      return target === null ? null : ctx.block('get_block_count', [target]);
    }

    // Duration (s) of this object's sound, resolving the name as other costume/sound slots do.
    case 'sound_duration': {
      if (!arity(1)) return null;
      const sound = resolveSoundValue(args[0], ctx);
      return sound === null ? null : ctx.block('get_sound_duration', [null, sound, null]);
    }

    case 'length': {
      if (!arity(1)) return null;
      const list = resolveList(args[0], ctx);
      if (list) return ctx.block('length_of_list', [null, list.id, null]);
      const argument = value(0);
      return argument && ctx.block('length_of_string', [null, argument, null]);
    }

    case 'contains': {
      if (!arity(2)) return null;
      const list = resolveList(args[0], ctx);
      if (!list) return ctx.error(node, 'contains() 의 첫 번째 인자는 리스트여야 합니다.');
      const item = value(1);
      return item && ctx.block('is_included_in_list', [null, list.id, null, item, null]);
    }

    case 'slice': {
      // 1-based, both ends included, as Entry substring.
      if (!arity(3)) return null;
      const string = value(0);
      const start = compileValue(args[1], ctx);
      const end = compileValue(args[2], ctx);
      return string && start && end && ctx.block('substring', [null, string, null, start, null, end, null]);
    }

    case 'count': {
      if (!arity(2)) return null;
      const string = value(0);
      const target = value(1);
      return string && target && ctx.block('count_match_string', [string, null, target, null]);
    }

    case 'join': {
      if (!arity(2)) return null;
      const first = value(0);
      const second = value(1);
      return first && second && ctx.block('combine_something', [null, first, null, second, null]);
    }

    case 'index_of': {
      // 1-based, 0 when not found, as Entry index_of_string.
      if (!arity(2)) return null;
      const string = value(0);
      const target = value(1);
      return string && target && ctx.block('index_of_string', [null, string, null, target, null]);
    }

    case 'replace': {
      if (!arity(3)) return null;
      const string = value(0);
      const from = value(1);
      const to = value(2);
      return string && from && to
        && ctx.block('replace_string', [null, string, null, from, null, to, null]);
    }

    case 'reverse': {
      if (!arity(1)) return null;
      const argument = value(0);
      return argument && ctx.block('reverse_of_string', [null, argument, null]);
    }

    case 'uppercase': case 'lowercase': {
      if (!arity(1)) return null;
      const argument = value(0);
      const mode = callee === 'uppercase' ? 'toUpperCase' : 'toLowerCase';
      return argument && ctx.block('change_string_case', [null, argument, null, mode, null]);
    }

    case 'now': {
      if (!arity(1)) return null;
      const units: Record<string, string> = {
        year: 'YEAR', month: 'MONTH', day: 'DAY', hour: 'HOUR',
        minute: 'MINUTE', second: 'SECOND', weekday: 'DAY_OF_WEEK',
      };
      const unit = args[0].type === 'String' ? units[args[0].value] : undefined;
      if (!unit) {
        return ctx.error(node, 'now() 는 "year", "month", "day", "hour", "minute", "second", "weekday" 만 받습니다.');
      }
      return ctx.block('get_date', [null, unit, null]);
    }

    case 'to_hex': {
      if (!arity(3)) return null;
      const red = value(0);
      const green = value(1);
      const blue = value(2);
      return red && green && blue && ctx.block('change_rgb_to_hex', [red, green, blue]);
    }

    case 'from_hex': {
      if (!arity(2)) return null;
      const channels: Record<string, string> = { red: 'r', green: 'g', blue: 'b' };
      const channel = args[1].type === 'Identifier' ? channels[args[1].name] : null;
      if (!channel) return ctx.error(node, 'from_hex() 의 두 번째 인자는 red, green, blue 중 하나여야 합니다.');
      const color = value(0);
      return color && ctx.block('change_hex_to_rgb', [color, channel]);
    }

    case 'random_color':
      return ctx.error(node, 'random_color() 는 draw_color = random_color() 형태로만 쓸 수 있습니다.');

    // --- tables ---------------------------------------------------------------
    case 'row_count':
    case 'column_count': {
      if (!arity(1)) return null;
      const table = tableArgument(args[0], callee, ctx);
      return table && ctx.block('get_table_count', [table.id, callee === 'row_count' ? 'ROW' : 'COL', null]);
    }

    case 'last_row': {
      if (!arity(2)) return null;
      const table = tableArgument(args[0], callee, ctx);
      const column = value(1);
      return table && column && ctx.block('get_value_from_last_row', [table.id, column, null]);
    }

    case 'correlation': {
      if (!arity(3)) return null;
      const table = tableArgument(args[0], callee, ctx);
      const [x, y] = [value(1), value(2)];
      return table && x && y && ctx.block('get_coefficient', [table.id, x, y, null]);
    }

    case 'lookup': {
      if (!arity(4)) return null;
      const table = tableArgument(args[0], callee, ctx);
      const [field, wanted, back] = [value(1), value(2), value(3)];
      return table && field && wanted && back
        && ctx.block('get_value_v_lookup', [table.id, field, wanted, back, null]);
    }

    default:
      if (expansionBlock(callee)) return compileExpansion(node, ctx);
      if (TABLE_CALCULATIONS[callee]) {
        if (!arity(2)) return null;
        const table = tableArgument(args[0], callee, ctx);
        const column = value(1);
        return table && column
          && ctx.block('calc_values_from_table', [table.id, column, TABLE_CALCULATIONS[callee], null]);
      }
      return ctx.error(node, `알 수 없는 함수 '${callee}' 입니다.`
        + didYouMean(callee, [...BUILTIN_FUNCTIONS, ...ctx.functionByName.keys()]));
  }
}

function literalKeyCode(node: Expr, ctx: Context, at: Node): string | null {
  if (node.type !== 'String') return ctx.error(at, '키 이름은 "space" 처럼 문자열로 직접 적어야 합니다.');
  const code = keyCodeOf(node.value);
  return code ?? ctx.error(at, `알 수 없는 키 이름 "${node.value}" 입니다.`
    + didYouMean(node.value, Object.keys(KEY_CODES)));
}

/** The name a decompile writes for an object slot the work no longer has. */
const MISSING_OBJECT = /^_missing_object_(.+)$/;

/** Object argument to Entry id; special targets like "mouse"/"wall" allowed by option. */
export function resolveTarget(
  node: Expr | null | undefined,
  ctx: Context,
  options: TargetOptions = {},
): string | null {
  if (!node || node.type !== 'String') {
    return ctx.error(node ?? null, '오브젝트 이름은 "player" 처럼 문자열로 직접 적어야 합니다.');
  }
  const name = node.value;

  if (name === 'mouse') return 'mouse';
  if (options.wall && name.startsWith('wall')) return name;
  if (options.self && (name === 'self' || name === 'this')) return 'self';
  if (options.all && name === 'all') return 'all';

  const id = ctx.objectId(name);
  if (id) return id;
  // `_missing_object_<id>` is what a decompile leaves where a block points at
  // an object the work no longer has. Entry keeps that slot and finds nothing
  // when the block runs, so the id goes back in the way it came out — unlike a
  // name nothing carries, which is a mistake worth stopping for.
  const dangling = MISSING_OBJECT.exec(name);
  if (dangling) {
    ctx.notice(node, `'${dangling[1]}' 오브젝트가 작품에 없습니다. 엔트리처럼 아이디만 남깁니다.`);
    return dangling[1]!;
  }
  return ctx.error(node, `'${name}' 이라는 오브젝트가 없습니다.${didYouMean(name, ctx.objectByName.keys())}`);
}
