/**
 * Rewrites blocks entry keeps only for old works into the current blocks that do
 * the same, so the rest of the decompiler reads one set. Each rule follows the
 * old block's `func` in entry's `block_entry.js`.
 */
import type { RawBlock, RawEntity } from './types.ts';

const isBlock = (value: unknown): value is RawBlock =>
  !!value && typeof value === 'object' && typeof (value as RawBlock).type === 'string';

const num = (value: string | number): RawBlock => ({ type: 'number', params: [String(value)] });
const self = (prop: 'rotation' | 'direction'): RawBlock =>
  ({ type: 'coordinate_object', params: [null, 'self', null, prop] });
const minus = (left: unknown, right: unknown): RawBlock =>
  ({ type: 'calc_basic', params: [left, 'MINUS', right] });
/** Keeps the old block's id and position, so comments and stacks still line up. */
const as = (block: RawBlock, type: string, params: unknown[]): RawBlock => ({ ...block, type, params });

/** A null slot reads as 0 in entry's `getNumberValue`. */
const valueOr0 = (value: unknown) => (isBlock(value) ? value : num(0));

const RULES: Record<string, (block: RawBlock, p: unknown[]) => RawBlock | null> = {
  rotate_by_angle: (b, p) => as(b, 'rotate_relative', [valueOr0(p[0]), null]),
  rotate_by_angle_dropdown: (b, p) => as(b, 'rotate_relative', [num(Number(p[0]) || 0), null]),
  see_angle: (b, p) => as(b, 'direction_absolute', [valueOr0(p[0]), null]),
  rotate_direction: (b, p) => as(b, 'direction_relative', [valueOr0(p[0]), null]),
  // rotation += value - (direction + rotation), i.e. rotation = value - direction.
  see_angle_direction: (b, p) => as(b, 'rotate_absolute', [minus(valueOr0(p[0]), self('direction')), null]),
  // Time and angle both read slot 1; no frames when that is 0.
  rotate_by_angle_time: (b, p) => (isBlock(p[1]) ? as(b, 'rotate_by_time', [p[1], p[1], null]) : null),
  get_rotation_direction: (b, p) =>
    as(b, 'coordinate_object', [null, 'self', null, String(p[0]).toUpperCase() === 'DIRECTION' ? 'direction' : 'rotation']),
  change_to_nth_shape: (b, p) => as(b, 'change_to_some_shape', [{ type: 'get_pictures', params: [p[0] ?? null] }, null]),
  // `opacity` raises alpha where `transparency` lowers it.
  set_effect_volume: (b, p) => (p[0] === 'opacity'
    ? as(b, 'add_effect_amount', ['transparency', minus(num(0), valueOr0(p[1])), null])
    : as(b, 'add_effect_amount', [p[0], valueOr0(p[1]), null])),
  // The brush kept opacity where it now keeps transparency.
  set_opacity: (b, p) => as(b, 'set_brush_tranparency', [minus(num(100), valueOr0(p[0])), null]),
  change_opacity: (b, p) => as(b, 'change_brush_transparency', [minus(num(0), valueOr0(p[0])), null]),
  sound_something: (b, p) => as(b, 'sound_something_with_block', [{ type: 'get_sounds', params: [p[0] ?? null] }, null]),
  sound_something_wait: (b, p) =>
    as(b, 'sound_something_wait_with_block', [{ type: 'get_sounds', params: [p[0] ?? null] }, null]),
  sound_something_second: (b, p) =>
    as(b, 'sound_something_second_with_block', [{ type: 'get_sounds', params: [p[0] ?? null] }, valueOr0(p[1]), null]),
  sound_something_second_wait: (b, p) =>
    as(b, 'sound_something_second_wait_with_block', [{ type: 'get_sounds', params: [p[0] ?? null] }, valueOr0(p[1]), null]),
  // Numbers on both sides (`x - 0`); `SMALLER`/`BIGGER` are the old names.
  boolean_comparison: (b, p) => as(b, 'boolean_basic_operator', [
    minus(valueOr0(p[0]), num(0)),
    p[1] === 'BIGGER' ? 'GREATER' : p[1] === 'SMALLER' ? 'LESS' : 'EQUAL',
    minus(valueOr0(p[2]), num(0)),
  ]),
  // Entry runs it as nothing.
  set_object_order: () => null,
};

/** The block with old blocks inside it rewritten; null where the block itself does nothing. */
function modernize(block: RawBlock): RawBlock | null {
  const params = (block.params ?? []).map((param) => (isBlock(param) ? modernize(param) : param));
  const statements = block.statements?.map(modernizeStack);
  const next: RawBlock = { ...block, params, ...(statements ? { statements } : {}) };
  const rule = RULES[String(block.type)];
  return rule ? rule(next, params) : next;
}

function modernizeStack(stack: RawBlock[]): RawBlock[] {
  return (Array.isArray(stack) ? stack : []).flatMap((block) => {
    if (!isBlock(block)) return [block];
    const next = modernize(block);
    return next ? [next] : [];
  });
}

/** `script` and `content` hold stacks as json text or as arrays; both come back in the shape they came in. */
function modernizeScript<T>(script: T): T {
  const text = typeof script === 'string';
  let stacks: unknown;
  try {
    stacks = text ? JSON.parse(script as string) : script;
  } catch {
    return script;
  }
  if (!Array.isArray(stacks) || !hasLegacy(stacks)) return script;
  const next = stacks.map((stack) => modernizeStack(stack as RawBlock[]));
  return (text ? JSON.stringify(next) : next) as T;
}

function hasLegacy(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasLegacy);
  if (!value || typeof value !== 'object') return false;
  const block = value as RawBlock;
  if (typeof block.type === 'string' && block.type in RULES) return true;
  return hasLegacy(block.params) || hasLegacy(block.statements);
}

/** The project with old blocks in every object script and function rewritten. */
export function modernizeLegacyBlocks(project: RawEntity): RawEntity {
  return {
    ...project,
    objects: (project.objects ?? []).map((object: RawEntity) => ({ ...object, script: modernizeScript(object.script) })),
    functions: (project.functions ?? []).map((fn: RawEntity) => ({ ...fn, content: modernizeScript(fn.content) })),
  };
}

export const LEGACY_BLOCKS: ReadonlySet<string> = new Set(Object.keys(RULES));
