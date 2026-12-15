/** Converts Entry value and judgement blocks to Tess expressions; unknown blocks leave a placeholder and a warning. */
import { KEY_CODES, STORE_FLAG_ON, STORE_FLAG_VARIABLE, isBooleanBlockType, isStoreFlag } from '@tess/core';
import { parkedItems } from './stmt.ts';
import { tessNumber, tessString, tessLiteral, ownsResource, isExactNumber } from './ident.ts';
import { expansionBlock } from '@tess/core';
import type { DecompileContext, RawBlock, ResourceInfo } from './types.ts';

const REVERSE_COMPARE: Record<string, string> = {
  EQUAL: '==', NOT_EQUAL: '!=', GREATER: '>', LESS: '<', GREATER_OR_EQUAL: '>=', LESS_OR_EQUAL: '<=',
};
const REVERSE_ARITHMETIC: Record<string, string> = { PLUS: '+', MINUS: '-', MULTI: '*', DIVIDE: '/' };
const TABLE_CALCULATION_NAMES: Record<string, string> = {
  SUM: 'sum', AVG: 'average', MAX: 'maximum', MIN: 'minimum',
  STDEV: 'stdev', MEDIAN: 'median',
};
const REVERSE_MATH: Record<string, string> = {
  sin: 'sin', cos: 'cos', tan: 'tan', asin_radian: 'asin', acos_radian: 'acos', atan_radian: 'atan',
  ln: 'ln', log: 'log10', floor: 'floor', ceil: 'ceil', round: 'round', abs: 'abs',
  factorial: 'factorial',
  // Entry offers `asin` next to `asin_radian`, but its calc_operation strips
  // everything after the first `_` before switching, so both run the same
  // `toDegrees(Math.asin(x))`. They therefore map to the same Tess function
  // rather than to a placeholder.
  asin: 'asin', acos: 'acos', atan: 'atan',
};
/** `@확장프로그램 == 1` is Tess `can_save`; the save manager sets that variable to 1 when present. */
function isStoreFlagTest(block: RawBlock, ctx: DecompileContext): boolean {
  const params = block.params ?? [];
  if (params[1] !== 'EQUAL') return false;
  const read = params[0] as RawBlock | undefined;
  if (read?.type !== 'get_variable') return false;
  const variable = ctx.varsById.get(String(read.params?.[0] ?? ''));
  if (!isStoreFlag(String(variable?.source.name ?? ''))) return false;
  const value = params[2] as RawBlock | undefined;
  const literal = value?.type === 'number' || value?.type === 'text'
    ? value.params?.[0]
    : value;
  return Number(literal) === STORE_FLAG_ON;
}

/**
 * Coordinate block properties to Tess property names, including costume number and name.
 *
 * @example
 * REVERSE_PROPERTY_COORD['picture_name']; // "costume"
 */
const REVERSE_PROPERTY_COORD: Record<string, string> = {
  x: 'x', y: 'y', rotation: 'angle', direction: 'way', size: 'size',
  picture_name: 'costume', picture_index: 'costume_number',
};
const REVERSE_OBJECT_COORD: Record<string, string> = { x: 'x', y: 'y', rotation: 'angle', direction: 'way', size: 'size' };
const REVERSE_DATE_UNITS: Record<string, string> = {
  YEAR: 'year', MONTH: 'month', DAY: 'day', HOUR: 'hour', MINUTE: 'minute', SECOND: 'second', DAY_OF_WEEK: 'weekday',
};
const REVERSE_HEX_CHANNEL: Record<string, string> = { r: 'red', g: 'green', b: 'blue' };
const REVERSE_STATE: Record<string, string> = {
  is_clicked: 'mouse_down', is_object_clicked: 'clicked', is_boost_mode: 'boost_mode',
  is_touch_supported: 'touchable', get_user_name: 'user_id', get_nickname: 'nickname',
  get_project_timer_value: 'timer', get_canvas_input_value: 'answer',
};

const REVERSE_KEY_CODE: Record<string, string> = {};
for (const [name, code] of Object.entries(KEY_CODES)) {
  if (!(String(code) in REVERSE_KEY_CODE)) REVERSE_KEY_CODE[String(code)] = name;
}

/**
 * Default for an empty value slot.
 *
 * @example
 * const defaultVal = EMPTY; // "0"
 */
const EMPTY = '0';

/**
 * A `#RRGGBB` colour literal as is, anything else as a Tess string.
 *
 * @param raw - raw string
 * @returns colour literal or Tess string
 *
 * @example
 * colorLiteral("#FF0000"); // "#FF0000"
 * colorLiteral("transparent"); // "transparent"
 * colorLiteral("blue"); // "\"blue\""
 */
export function colorLiteral(raw: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  if (raw === 'transparent') return 'transparent';
  return tessString(raw);
}

/**
 * Object slot value as a Tess name; a deleted object becomes `_missing_object_<id>`, which the
 * compiler maps back to the id (same rule as `_missing_var_*`).
 */
export function targetName(ctx: DecompileContext, raw: unknown): string {
  if (raw === 'self' || raw === 'mouse') return raw;
  if (typeof raw === 'string' && raw.startsWith('wall')) return raw;
  const object = ctx.objectsById.get(raw as string);
  if (object) return object.identifier;
  ctx.warnings.add(
    `'${String(raw)}' 을(를) 가리키는 블록이 있지만 그 오브젝트가 작품에 없습니다 — 아이디를 그대로 남겼습니다.`,
  );
  return `_missing_object_${String(raw)}`;
}

/**
 * Reference to a costume or sound chosen from an editor list; inside global functions the object
 * is unknown, so the id is kept.
 *
 * @param ctx - decompile context
 * @param id - resource id
 * @param byId - resources by id
 * @param nameOf - name of a resource by id
 * @returns Tess expression
 *
 * @example
 * resourceRef(ctx, "sound_1", soundsById, soundName);
 */
function resourceRef(
  ctx: DecompileContext,
  id: string,
  byId: Map<string, ResourceInfo>,
  nameOf: (id: string) => string,
): string {
  if (ctx.inFunction && byId.has(id) && !ownsResource(ctx, byId.get(id))) return tessString(id);
  return tessString(nameOf(id));
}

const BARE_NAME = /^[\p{L}_][\p{L}0-9_]*$/u;

/**
 * Whether `${text}[i]` reads the i-th character of `text`. It must be a single
 * name, and not a list or table name — on those, `[i]` reads an item or a cell
 * instead (compiler/expression.ts resolveList).
 */
function indexableName(text: string, ctx: DecompileContext): boolean {
  if (!BARE_NAME.test(text)) return false;
  for (const info of ctx.varsById.values()) if (info.isList && info.identifier === text) return false;
  for (const info of ctx.tablesById.values()) if (info.identifier === text) return false;
  return true;
}

/** `stringParam_xxxx` · `booleanParam_xxxx` — a function's parameter in its body. */
function isParamBlock(type: string): boolean {
  return type.startsWith('stringParam_') || type.startsWith('booleanParam_');
}

/** Sound-playing statement blocks; in a value slot the `SOUND_PROBE` rule below applies. */
const SOUND_PLAY_BLOCKS = new Set([
  'sound_something_with_block',
  'sound_something_wait_with_block',
  'sound_something_second_with_block',
  'sound_something_second_wait_with_block',
  'sound_from_to',
  'sound_from_to_and_wait',
]);

/**
 * A sound block in a value slot reads as 1: tessvm starts only after every sound has loaded.
 * The block itself is dropped.
 */
function soundProbe(ctx: DecompileContext, block: RawBlock | undefined): string | null {
  if (!block?.type || !SOUND_PLAY_BLOCKS.has(block.type)) return null;
  ctx.notices.add(
    `값 자리의 '${block.type}' 은(는) 소리가 다 준비됐는지 보는 자리라 1 로 옮겼습니다.`,
  );
  return '1';
}

/**
 * Function local name, or null when it is not the current function's. Entry looks only in the
 * running function and returns `0` otherwise (`Entry.Func.getValue`); copied functions can still
 * point at the original's locals.
 */
function funcLocal(ctx: DecompileContext, id: string): string | null {
  const name = ctx.funcLocalName(id);
  if (name === null) {
    ctx.notices.add(
      `'${id}' 은(는) 다른 함수의 지역변수입니다. 엔트리도 이 자리를 0 으로 읽으므로 그렇게 옮겼습니다.`,
    );
  }
  return name;
}

/**
 * `<판단> + 0`: PLUS keeps a raw judgement as JS true/false, so the sum is 1 or 0
 * plus the number. Read as `num(<판단>)`.
 */
function countedJudgement(left: unknown, right: unknown, ctx: DecompileContext): string | null {
  const raw = (node: unknown) => !!node && typeof node === 'object' && isBooleanBlockType(String((node as RawBlock).type));
  const number = (node: unknown) => {
    const value = typeof node === 'object' && node && ['number', 'text'].includes(String((node as RawBlock).type))
      ? (node as RawBlock).params?.[0]
      : node;
    return (typeof value === 'number' || typeof value === 'string') && isExactNumber(String(value)) ? Number(value) : null;
  };
  const [judgement, other] = raw(left) ? [left, right] : raw(right) ? [right, left] : [null, null];
  if (!judgement || (judgement as RawBlock).type === 'function_field_boolean') return null;
  const amount = number(other);
  if (amount === null) return null;
  const counted = `num(${exprOf(judgement, ctx)})`;
  return amount === 0 ? counted : `(${counted} + ${tessNumber(amount)})`;
}

/**
 * A judgement slot. A value block there is read with Entry's `getBooleanValue`
 * (0, "0", "" and false are false, other text true); Tess puts a computed value
 * there as is, while a bare literal would become a true block, so a literal is
 * written `bool(값)`.
 */
export function condOf(block: any, ctx: DecompileContext): string {
  const expr = exprOf(block, ctx);
  if (block === null || block === undefined || block === '') return expr;
  if (typeof block === 'object') {
    const type = String(block.type ?? '');
    if (isBooleanBlockType(type) || type === 'function_field_string') return expr;
  }
  if (expr === 'true' || expr === 'false') return expr;
  const literal = typeof block !== 'object' || ['number', 'text', 'angle'].includes(String(block.type ?? ''));
  return literal ? `bool(${expr})` : expr;
}

function placeholder(ctx: DecompileContext, block: RawBlock | undefined): string {
  const probe = soundProbe(ctx, block);
  if (probe !== null) return probe;
  const type = block?.type ?? '(빈 슬롯)';
  ctx.warnings.add(`값 블록 '${type}' 은(는) 아직 옮길 수 없습니다.`);
  return `"[decompile: ${type}]"`;
}

/**
 * Converts one value or judgement block to a Tess expression.
 *
 * @param block - Entry block
 * @param ctx - decompile context
 * @returns Tess expression
 *
 * @example
 * const expr = exprOf({ type: 'number', params: [42] }, ctx);
 * console.log(expr); // "42"
 */
export function exprOf(block: any, ctx: DecompileContext): string {
  if (block === null || block === undefined) return EMPTY;
  if (typeof block === 'string') return tessString(block);
  if (typeof block === 'number') return tessNumber(block);
  if (typeof block !== 'object' || !block.type) return EMPTY;

  const p = block.params ?? [];
  const at = (i: number) => p[i];

  switch (block.type) {
    /**
     * Number and text blocks both return their text; literals that read back unchanged become numbers,
     * others (e.g. "01") strings.
     */
    case 'number': case 'text': {
      const raw = String(at(0) ?? '');
      if (raw === 'transparent') return 'transparent';
      if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
      return isExactNumber(raw) ? raw : tessString(raw);
    }
    case 'angle': return tessNumber(Number(at(0)) || 0);

    case 'get_variable': return ctx.varName(at(0));
    case 'get_func_variable': return funcLocal(ctx, at(0)) ?? '0';

    case 'coordinate_object': {
      const target = at(1);
      const coordinate = REVERSE_PROPERTY_COORD[at(3)] ?? REVERSE_OBJECT_COORD[at(3)];
      if (!coordinate) return placeholder(ctx, block);
      if (target === 'self' || target === null) return coordinate;
      return `${coordinate}(${tessString(targetName(ctx, target))})`;
    }
    // --- legacy names (blocks Entry keeps for old works) ---------------------------
    case 'get_x_coordinate': return 'x';
    case 'get_y_coordinate': return 'y';
    case 'calc_mod': return `(${exprOf(at(0), ctx)} % ${exprOf(at(2), ctx)})`;
    case 'calc_share': return `(${exprOf(at(0), ctx)} // ${exprOf(at(2), ctx)})`;
    // The pre-`calc_basic` operator blocks: one block per operator, operands at 0 and 2.
    // Entry reads both sides as numbers here, so `+` never concatenates in these.
    case 'calc_plus': return `(${exprOf(at(0), ctx)} + ${exprOf(at(2), ctx)})`;
    case 'calc_minus': return `(${exprOf(at(0), ctx)} - ${exprOf(at(2), ctx)})`;
    case 'calc_times': return `(${exprOf(at(0), ctx)} * ${exprOf(at(2), ctx)})`;
    case 'calc_divide': return `(${exprOf(at(0), ctx)} / ${exprOf(at(2), ctx)})`;
    // The pre-`boolean_basic_operator` comparisons, same operand slots.
    case 'boolean_equal': return `(${exprOf(at(0), ctx)} == ${exprOf(at(2), ctx)})`;
    case 'boolean_bigger': return `(${exprOf(at(0), ctx)} > ${exprOf(at(2), ctx)})`;
    case 'boolean_smaller': return `(${exprOf(at(0), ctx)} < ${exprOf(at(2), ctx)})`;
    // List-index `첫번째`, `마지막`, `무작위`: Entry resolves the text in the index slot
    // (`Entry.getListRealIndex`), and tessvm does the same.
    case 'options_for_list': return tessString(String(at(0) ?? 'FIRST'));

    case 'coordinate_mouse': {
      const coordinate = REVERSE_OBJECT_COORD[at(1)];
      return coordinate ? `${coordinate}(${tessString('mouse')})` : placeholder(ctx, block);
    }

    case 'calc_basic': {
      const op = REVERSE_ARITHMETIC[at(1)];
      if (!op) return placeholder(ctx, block);
      const counted = op === '+' ? countedJudgement(at(0), at(2), ctx) : null;
      if (counted) return counted;
      return `(${exprOf(at(0), ctx)} ${op} ${exprOf(at(2), ctx)})`;
    }
    case 'quotient_and_mod': {
      const op = at(5) === 'MOD' ? '%' : '//';
      return `(${exprOf(at(1), ctx)} ${op} ${exprOf(at(3), ctx)})`;
    }
    case 'calc_rand': return `random(${exprOf(at(1), ctx)}, ${exprOf(at(3), ctx)})`;
    case 'calc_operation': {
      const op = at(3);
      if (op === 'square') return `(${exprOf(at(1), ctx)} ** 2)`;
      if (op === 'root') return `(${exprOf(at(1), ctx)} ** 0.5)`;
      // Fractional part as `|x| - floor(|x|)`: `-` subtracts decimally like Entry's
      // BigNumber operator, while `%` would give binary float digits.
      if (op === 'unnatural') {
        const value = `abs(${exprOf(at(1), ctx)})`;
        return `(${value} - floor(${value}))`;
      }
      // Entry checks the operator against its own list and takes anything else
      // as `round` (`block_calc.js`), so an operator this does not know is not
      // a block it cannot carry over — it is a rounding.
      const fn = REVERSE_MATH[op as string] ?? 'round';
      return `${fn}(${exprOf(at(1), ctx)})`;
    }

    case 'boolean_basic_operator': {
      const op = REVERSE_COMPARE[at(1)];
      if (!op) return placeholder(ctx, block);
      if (isStoreFlagTest(block, ctx)) return 'can_save';
      return `(${exprOf(at(0), ctx)} ${op} ${exprOf(at(2), ctx)})`;
    }
    case 'boolean_and_or': return `(${condOf(at(0), ctx)} ${at(1) === 'AND' ? 'and' : 'or'} ${condOf(at(2), ctx)})`;
    /** Entry's older and/or pair, kept for works saved before `boolean_and_or`. */
    case 'boolean_and': return `(${condOf(at(0), ctx)} and ${condOf(at(2), ctx)})`;
    case 'boolean_or': return `(${condOf(at(0), ctx)} or ${condOf(at(2), ctx)})`;
    case 'boolean_not': return `not (${condOf(at(1), ctx)})`;
    case 'function_field_string':
    case 'function_field_boolean': {
      const items = parkedItems(block, ctx);
      return items === null ? placeholder(ctx, block) : `do(${items.join(', ')})`;
    }
    case 'True': return 'true';
    case 'False': return 'false';
    /** Wrapper for a judgement used as a value; Tess allows judgements there, so only the inner expression is converted. */
    case 'get_boolean_value': return `str(${condOf(at(0), ctx)})`;
    case 'is_clicked': case 'is_object_clicked': case 'is_boost_mode':
    case 'is_touch_supported': case 'get_user_name': case 'get_nickname':
    case 'get_project_timer_value': case 'get_canvas_input_value':
      return REVERSE_STATE[block.type];
    case 'get_sound_volume': return 'sound_volume';
    case 'get_sound_speed': return 'sound_speed';
    case 'get_block_count': {
      const target = at(0);
      if (!target || target === 'all') return 'block_count';
      return `block_count(${tessString(targetName(ctx, target))})`;
    }
    case 'is_press_some_key': {
      // A code with no name of its own is written as the number itself.
      const code = String(at(0) ?? '').trim();
      const key = REVERSE_KEY_CODE[code] ?? (/^[0-9]{1,3}$/.test(code) ? code : null);
      return key ? `key_down(${tessString(key)})` : placeholder(ctx, block);
    }
    case 'reach_something': return `touching(${tessString(targetName(ctx, at(1)))})`;
    case 'distance_something': return `distance(${tessString(targetName(ctx, at(1)))})`;
    case 'is_current_device_type': return `(device == ${tessString(at(0))})`;
    case 'is_type': {
      const type = at(2);
      const kind = type === 'ko' ? 'ko' : type === 'en' ? 'en' : 'number';
      return `(type(${exprOf(at(0), ctx)}) == ${tessString(kind)})`;
    }

    case 'value_of_index_from_list': {
      const list = ctx.varName(at(1));
      return `${list}[${exprOf(at(3), ctx)}]`;
    }
    case 'char_at': {
      const index = exprOf(at(3), ctx);
      const target = exprOf(at(1), ctx);
      // `이름[i]` is the only Tess form that compiles back to char_at, and it
      // takes a bare name (parser.js indexExpr). Everything else has to go
      // through slice, which evaluates the index twice — a different value
      // every time when the index is random or an answer.
      if (indexableName(target, ctx)) return `${target}[${index}]`;
      const literalIndex = at(3) === null || at(3) === undefined
        || ['number', 'text'].includes((at(3) as RawBlock | undefined)?.type ?? '');
      if (!literalIndex) {
        ctx.warnings.add(
          `'${target}' 의 글자 하나를 읽는 자리는 slice 로 옮겼습니다 — 자리 번호가 두 번 계산되니, `
          + '그 안에 무작위 수처럼 부를 때마다 달라지는 값이 있으면 결과가 달라집니다.',
        );
      }
      return `slice(${target}, ${index}, ${index})`;
    }
    case 'length_of_list': return `length(${ctx.varName(at(1))})`;
    case 'length_of_string': return `length(${exprOf(at(1), ctx)})`;
    case 'is_included_in_list': return `contains(${ctx.varName(at(1))}, ${exprOf(at(3), ctx)})`;
    case 'combine_something': return `join(${exprOf(at(1), ctx)}, ${exprOf(at(3), ctx)})`;
    case 'substring': return `slice(${exprOf(at(1), ctx)}, ${exprOf(at(3), ctx)}, ${exprOf(at(5), ctx)})`;
    case 'count_match_string': return `count(${exprOf(at(0), ctx)}, ${exprOf(at(2), ctx)})`;
    case 'index_of_string': return `index_of(${exprOf(at(1), ctx)}, ${exprOf(at(3), ctx)})`;
    case 'replace_string': return `replace(${exprOf(at(1), ctx)}, ${exprOf(at(3), ctx)}, ${exprOf(at(5), ctx)})`;
    case 'reverse_of_string': return `reverse(${exprOf(at(1), ctx)})`;
    case 'change_string_case': return `${at(3) === 'toUpperCase' ? 'uppercase' : 'lowercase'}(${exprOf(at(1), ctx)})`;
    case 'get_date': {
      const unit = REVERSE_DATE_UNITS[at(1)];
      return unit ? `now(${tessString(unit)})` : placeholder(ctx, block);
    }
    case 'change_rgb_to_hex': return `to_hex(${exprOf(at(0), ctx)}, ${exprOf(at(1), ctx)}, ${exprOf(at(2), ctx)})`;
    case 'change_hex_to_rgb': {
      const channel = REVERSE_HEX_CHANNEL[at(1)];
      return channel ? `from_hex(${exprOf(at(0), ctx)}, ${channel})` : placeholder(ctx, block);
    }
    case 'text_read': return `text_content(${tessString(targetName(ctx, at(0)))})`;

    // --- tables ---------------------------------------------------------------
    case 'get_table_count':
      return `${String(at(1)) === 'COL' ? 'column_count' : 'row_count'}(${ctx.tableName(at(0))})`;
    case 'get_value_from_table':
      return `${ctx.tableName(at(0))}[${exprOf(at(1), ctx)}, ${exprOf(at(2), ctx)}]`;
    case 'get_value_from_cell':
      return `${ctx.tableName(at(0))}[${exprOf(at(1), ctx)}]`;
    // Column dropdown: Entry shows the name but stores the 1-based column number, which table slots read.
    case 'get_table_fields':
      return tessLiteral(at(0));
    case 'get_value_from_last_row':
      return `last_row(${ctx.tableName(at(0))}, ${exprOf(at(1), ctx)})`;
    case 'calc_values_from_table': {
      const calc = TABLE_CALCULATION_NAMES[String(at(2))];
      if (!calc) return placeholder(ctx, block);
      return `${calc}(${ctx.tableName(at(0))}, ${exprOf(at(1), ctx)})`;
    }
    case 'get_coefficient':
      return `correlation(${ctx.tableName(at(0))}, ${exprOf(at(1), ctx)}, ${exprOf(at(2), ctx)})`;
    case 'get_value_v_lookup':
      return `lookup(${ctx.tableName(at(0))}, ${exprOf(at(1), ctx)}, `
        + `${exprOf(at(2), ctx)}, ${exprOf(at(3), ctx)})`;

    case 'get_pictures': return resourceRef(ctx, at(0), ctx.picturesById, ctx.pictureName);
    case 'get_sounds': return resourceRef(ctx, at(0), ctx.soundsById, ctx.soundName);
    /** Sound length blocks use the sound id from the dropdown field. */
    case 'get_sound_duration':
      return `sound_duration(${resourceRef(ctx, at(1), ctx.soundsById, ctx.soundName)})`;
    /**
     * The chosen colour (#RRGGBB) from a colour field as a literal.
     * Both blocks are primitive colour pickers holding that hex string: `color`
     * fills the brush blocks' slot, `text_color` the text blocks' one.
     */
    case 'color': case 'text_color': return colorLiteral(String(at(0) ?? ''));

    /** User function calls and expansion blocks. */
    default: {
      /** Expansion block dropdowns become strings, value slots expressions. */
      const expansion = expansionBlock(block.type);
      if (expansion && expansion.kind !== 'statement') return expansionCall(block, ctx);

      /** Blocks referencing parameters inside a function body. */
      const paramName = ctx.funcParamName?.(block.type);
      if (paramName) return paramName;
      // A parameter block of some other function — dragged in while the work was
      // being written, and left there. Entry finds nothing for it in the running
      // function's `paramMap` and hands the slot an empty value, so the slot is
      // written the way an empty slot is rather than as a name nothing declares.
      if (isParamBlock(block.type)) {
        ctx.notices.add(
          `'${block.type}' 은(는) 다른 함수의 매개변수입니다. 엔트리도 이 자리를 빈 값으로 읽으므로 그렇게 옮겼습니다.`,
        );
        return block.type.startsWith('booleanParam_') ? 'false' : EMPTY;
      }

      if (block.type.startsWith('func_')) {
        const fn = ctx.functionsById.get(block.type.slice('func_'.length));
        if (fn) {
          return `${fn.name}(${callArguments(fn.params, p, ctx).join(', ')})`;
        }
      }
      return placeholder(ctx, block);
    }
  }
}

/** Arguments of a user function call; a `name?` parameter is a judgement slot. */
export function callArguments(params: string[], values: unknown[], ctx: DecompileContext): string[] {
  return values
    .filter((_: unknown, i: number) => i < params.length)
    .map((value: unknown, i: number) => (params[i]!.endsWith('?') ? condOf(value, ctx) : exprOf(value, ctx)));
}

/** An expansion block written as a call: fields as strings, value slots as expressions. */
export function expansionCall(block: any, ctx: DecompileContext): string {
  const expansion = expansionBlock(block.type)!;
  const params = block.params ?? [];
  const args = expansion.slots.map((slot, i) => (slot === 'value'
    ? exprOf(params[i], ctx)
    : tessString(String(params[i] ?? ''))));
  return `${block.type}(${args.join(', ')})`;
}
