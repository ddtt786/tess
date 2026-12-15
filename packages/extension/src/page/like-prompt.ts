/**
 * @fileoverview Finds scenes that hold a work back until the viewer likes it,
 * and rewrites them to move straight on. Matching is by block structure only:
 * names, ids and pictures are free to differ.
 */
import type { EntryWork } from './entry-project.ts';
import { LEARNED_PROMPTS } from './like-learned.ts';

export interface Block {
  type: string;
  params?: unknown[];
  statements?: Block[][];
  [key: string]: unknown;
}

export interface WorkObject {
  id: string;
  scene: string;
  script?: string;
}

interface WorkVariable {
  id: string;
  variableType?: string;
  isCloud?: boolean;
  isRealTime?: boolean;
}

// ---------------------------------------------------------------------------
//  Patterns
// ---------------------------------------------------------------------------
export const ANY = Symbol('any');
/** Binds an id; every use of the same name must see the same id. */
export interface Ref {
  ref: string;
}
export interface BlockPattern {
  t: string | string[];
  p?: Pattern[];
  s?: BlockPattern[][];
}
export type Pattern = typeof ANY | Ref | BlockPattern | string | number | null;

/** JSON form of a pattern: `{ any: true }` stands for `ANY`. */
export type StoredPattern = { any: true } | Ref | StoredBlockPattern | string | number | null;
export interface StoredBlockPattern {
  t: string | string[];
  p?: StoredPattern[];
  s?: StoredBlockPattern[][];
}
/** A timed prompt added by `like-survey.ts`. */
export interface LearnedPrompt {
  /** Work the run was taken from. */
  source: string;
  run: StoredBlockPattern[];
}

/** Stored form to matcher form. */
export function revivePattern(stored: StoredPattern): Pattern {
  if (stored === null || typeof stored !== 'object') return stored;
  if ('any' in stored) return ANY;
  if ('ref' in stored) return { ref: stored.ref };
  return reviveBlock(stored);
}

function reviveBlock(stored: StoredBlockPattern): BlockPattern {
  const block: BlockPattern = { t: stored.t };
  if (stored.p) block.p = stored.p.map(revivePattern);
  if (stored.s) block.s = stored.s.map((body) => body.map(reviveBlock));
  return block;
}

/** Matcher form to stored form. */
export function storePattern(pattern: Pattern): StoredPattern {
  if (pattern === ANY) return { any: true };
  if (pattern === null || typeof pattern !== 'object') return pattern;
  if ('ref' in pattern) return { ref: pattern.ref };
  const block: StoredBlockPattern = { t: pattern.t };
  if (pattern.p) block.p = pattern.p.map(storePattern);
  if (pattern.s) block.s = pattern.s.map((body) => body.map((part) => storePattern(part) as StoredBlockPattern));
  return block;
}

const ref = (name: string): Ref => ({ ref: name });
const num = (value: number): BlockPattern => ({ t: ['number', 'text'], p: [value] });
const calc = (left: Pattern, op: string, right: Pattern): BlockPattern => ({ t: 'calc_basic', p: [left, op, right] });
const self = (property: string): BlockPattern => ({ t: 'coordinate_object', p: [null, 'self', null, property] });
const getVar = (name: string): BlockPattern => ({ t: 'get_variable', p: [ref(name), null] });
/** `(target - self.property) / divisor` */
const ease = (target: number, property: string, divisor: number) =>
  calc(calc(num(target), 'MINUS', self(property)), 'DIVIDE', num(divisor));
/** `v = (target - size) / divisor + v * keep` */
const spring = (target: number, divisor: number, keep: number): BlockPattern => ({
  t: 'set_variable',
  p: [ref('v'), calc(ease(target, 'size', divisor), 'PLUS', calc(getVar('v'), 'MULTI', num(keep))), null],
});
const repeat = (...body: BlockPattern[]): BlockPattern => ({ t: 'repeat_basic', p: [ANY, null], s: [body] });
const scaleBy = (value: Pattern): BlockPattern => ({ t: 'change_scale_size', p: [value, null] });

/** Pop-in, two costume swaps and a settle: the core of the first animated kind. */
const POP_AND_SETTLE: BlockPattern[] = [
  repeat(spring(80, 10, 0.65), scaleBy(getVar('v'))),
  { t: 'change_to_some_shape', p: [ANY, null] },
  repeat(scaleBy(ease(85, 'size', 10))),
  { t: 'change_to_some_shape', p: [ANY, null] },
  { t: 'sound_from_to', p: [ANY, ANY, ANY, null] },
  repeat(spring(80, 10, 0.95), { t: 'move_y', p: [ease(10, 'y', 20), null] }, scaleBy(getVar('v'))),
];

/** Pop-in with a turn, a hold, then shrink away: the core of the second animated kind. */
const POP_HOLD_SHRINK: BlockPattern[] = [
  { t: 'show', p: [null] },
  { t: 'sound_something_with_block', p: [ANY, null] },
  repeat(spring(100, 10, 0.8), { t: 'rotate_relative', p: [ease(0, 'rotation', 10), null] }, scaleBy(getVar('v'))),
  { t: 'wait_second', p: [ANY, null] },
  repeat(scaleBy(ease(0, 'size', 5))),
  { t: 'hide', p: [null] },
];

/** Built-in animations; `ANIMATIONS` adds the runs from `like-survey.ts`. */
export const BUILT_IN_ANIMATIONS: BlockPattern[][] = [POP_AND_SETTLE, POP_HOLD_SHRINK];
export const ANIMATIONS: BlockPattern[][] = [
  ...BUILT_IN_ANIMATIONS,
  ...LEARNED_PROMPTS.map((prompt) => prompt.run.map(reviveBlock)),
];

// ---------------------------------------------------------------------------
//  Matching
// ---------------------------------------------------------------------------
type Bindings = Map<string, string>;

export function isBlock(value: unknown): value is Block {
  return typeof value === 'object' && value !== null && typeof (value as Block).type === 'string';
}

function matchValue(pattern: Pattern, value: unknown, bound: Bindings): boolean {
  if (pattern === ANY) return true;
  if (pattern === null) return value === null || value === undefined;
  if (typeof pattern === 'number') return value !== '' && value !== null && Number(value) === pattern;
  if (typeof pattern === 'string') return value === pattern;
  if ('ref' in pattern) {
    if (typeof value !== 'string') return false;
    const seen = bound.get(pattern.ref);
    if (seen === undefined) bound.set(pattern.ref, value);
    return seen === undefined || seen === value;
  }
  return isBlock(value) && matchBlock(pattern, value, bound);
}

function matchBlock(pattern: BlockPattern, block: Block, bound: Bindings): boolean {
  const types = Array.isArray(pattern.t) ? pattern.t : [pattern.t];
  if (!types.includes(block.type)) return false;
  const params = block.params ?? [];
  for (const [at, part] of (pattern.p ?? []).entries()) {
    if (!matchValue(part, params[at], bound)) return false;
  }
  for (const [at, body] of (pattern.s ?? []).entries()) {
    if (!matchList(body, block.statements?.[at] ?? [], bound)) return false;
  }
  return true;
}

export function matchList(patterns: BlockPattern[], blocks: Block[], bound: Bindings): boolean {
  return patterns.length === blocks.length && patterns.every((pattern, at) => matchBlock(pattern, blocks[at]!, bound));
}

/** Index just past the first run of `blocks` that matches `patterns`, or -1. */
export function findRun(patterns: BlockPattern[], blocks: Block[]): number {
  for (let start = 0; start + patterns.length <= blocks.length; start += 1) {
    if (matchList(patterns, blocks.slice(start, start + patterns.length), new Map())) return start + patterns.length;
  }
  return -1;
}

// ---------------------------------------------------------------------------
//  Scene graph
// ---------------------------------------------------------------------------
const SCENE_CHANGES = new Set(['start_scene', 'start_neighbor_scene']);

export function* walk(blocks: Block[]): Generator<Block> {
  for (const block of blocks) {
    if (!isBlock(block)) continue;
    yield block;
    for (const param of block.params ?? []) if (isBlock(param)) yield* walk([param]);
    for (const body of block.statements ?? []) yield* walk(body ?? []);
  }
}

/** The scene a scene-change block leads to, or null when it cannot be told. */
export function sceneAfter(block: Block, from: string, sceneIds: string[]): string | null {
  const target = block.params?.[0];
  if (block.type === 'start_scene') return typeof target === 'string' ? target : null;
  const at = sceneIds.indexOf(from);
  if (at < 0) return null;
  if (target === 'next') return sceneIds[at + 1] ?? null;
  if (target === 'pre') return sceneIds[at - 1] ?? null;
  return null;
}

export interface Thread {
  object: WorkObject;
  blocks: Block[];
}

export function threadsOf(object: WorkObject): Block[][] {
  try {
    const threads = JSON.parse(object.script ?? '[]') as unknown;
    return Array.isArray(threads) ? threads.filter(Array.isArray) as Block[][] : [];
  } catch {
    return [];
  }
}

/**
 * The first scene change reached from `blocks`, following messages cast there to
 * their handlers in the same scene.
 */
export function exitFrom(blocks: Block[], scene: string, threads: Thread[], sceneIds: string[], seen = new Set<string>()): Block | null {
  for (const block of walk(blocks)) {
    if (SCENE_CHANGES.has(block.type)) {
      const target = sceneAfter(block, scene, sceneIds);
      if (target && target !== scene) return block;
    }
    if (block.type === 'message_cast' || block.type === 'message_cast_wait') {
      const message = block.params?.[0];
      if (typeof message !== 'string' || seen.has(message)) continue;
      seen.add(message);
      for (const thread of threads) {
        const hat = thread.blocks[0];
        if (hat?.type === 'when_message_cast' && hat.params?.[1] === message) {
          const found = exitFrom(thread.blocks.slice(1), scene, threads, sceneIds, seen);
          if (found) return found;
        }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
//  Rewrites
// ---------------------------------------------------------------------------
const nickname: BlockPattern = { t: 'get_nickname' };
const inList: BlockPattern = { t: 'is_included_in_list', p: [null, ref('list'), null, nickname] };
const onward: BlockPattern = { t: ['start_scene', 'start_neighbor_scene'] };
const addSelf: BlockPattern = { t: 'add_value_to_list', p: [nickname, ref('list')] };
/** Scene start: go on if the viewer is on a shared list, else add them and stop there. */
const LIST_GATES: BlockPattern[][] = [
  [{ t: 'if_else', p: [inList], s: [[onward], [addSelf]] }],
  [{ t: '_if', p: [inList], s: [[onward]] }, addSelf],
];

/** A copy of a scene-change block with only what it needs. */
function sceneChange(block: Block): Block {
  return { type: block.type, params: [...(block.params ?? [])], statements: [] };
}

/** Scenes changed by `skipLikePrompts`, by kind. */
export interface SkippedPrompts {
  /** Gates that held the work until it was restarted. */
  gates: number;
  /** Animations that would have moved on by themselves. */
  timed: number;
  /** Each skipped scene and the scene it leads to, as indices into `work.scenes`. */
  redirects: Array<[number, number]>;
}

/** Rewrites the work in place. `animations` defaults to `ANIMATIONS`. */
export function skipLikePrompts(work: EntryWork, animations: BlockPattern[][] = ANIMATIONS): SkippedPrompts {
  const objects = (work.objects ?? []) as unknown as WorkObject[];
  const sceneIds = ((work.scenes ?? []) as Array<{ id: string }>).map((scene) => scene.id);
  const sharedLists = new Set(
    ((work.variables ?? []) as unknown as WorkVariable[])
      .filter((variable) => variable.variableType === 'list' && (variable.isCloud || variable.isRealTime))
      .map((variable) => variable.id),
  );
  const parsed = new Map(objects.map((object) => [object, threadsOf(object)]));
  const changed = new Set<WorkObject>();
  const gates = new Set<string>();
  const timed = new Set<string>();
  const redirects: Array<[number, number]> = [];
  const redirect = (from: string, to: string) => redirects.push([sceneIds.indexOf(from), sceneIds.indexOf(to)]);

  for (const scene of sceneIds) {
    const threads: Thread[] = objects
      .filter((object) => object.scene === scene)
      .flatMap((object) => parsed.get(object)!.map((blocks) => ({ object, blocks })));

    for (const thread of threads) {
      if (thread.blocks[0]?.type !== 'when_scene_start') continue;

      // A list gate that is the whole scene-start thread.
      const body = thread.blocks.slice(1);
      const bound: Bindings = new Map();
      if (LIST_GATES.some((gate) => { bound.clear(); return matchList(gate, body, bound); }) && sharedLists.has(bound.get('list')!)) {
        const onward = body[0]!.statements![0]![0]!;
        const target = sceneAfter(onward, scene, sceneIds);
        if (target && target !== scene) {
          thread.blocks.splice(1, body.length, sceneChange(onward));
          changed.add(thread.object);
          gates.add(scene);
          redirect(scene, target);
          continue;
        }
      }

      // An animation that ends by leaving the scene.
      for (const animation of animations) {
        const end = findRun(animation, thread.blocks);
        if (end < 0) continue;
        const exit = exitFrom(thread.blocks.slice(end), scene, threads, sceneIds);
        if (!exit) continue;
        thread.blocks.splice(1, thread.blocks.length - 1, sceneChange(exit));
        changed.add(thread.object);
        timed.add(scene);
        redirect(scene, sceneAfter(exit, scene, sceneIds)!);
        break;
      }
    }
  }

  for (const object of changed) object.script = JSON.stringify(parsed.get(object));
  return { gates: gates.size, timed: timed.size, redirects };
}
