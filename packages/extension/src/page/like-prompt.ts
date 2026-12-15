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
  name?: string;
  entity?: { text?: unknown; visible?: boolean };
  sprite?: { pictures?: Array<{ name?: string }>; sounds?: Array<{ name?: string }> };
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
//  Start of a work
// ---------------------------------------------------------------------------
/** Words that mention a like. */
export const LIKE_WORDS = /좋아요|좋댓|하트|북마크|[♥❤♡]|\blikes?\b/i;
/** Wording that asks the viewer to like the work. */
export const LIKE_REQUEST =
  /(좋아요|좋댓|북마크)[^]{0,15}?(눌러|누르|부탁|꾹|해\s*주|좀)|(좋아요|북마크)\s*(와|과|랑|하고|&|,|\/)\s*(좋아요|북마크)/i;

/** Scenes counted as the start even when nothing leads there by itself. */
const LEADING_SCENES = 2;

function sceneThreadsOf(objects: WorkObject[], parsed: Map<WorkObject, Block[][]>, scene: string): Thread[] {
  return objects
    .filter((object) => object.scene === scene)
    .flatMap((object) => (parsed.get(object) ?? threadsOf(object)).map((blocks) => ({ object, blocks })));
}

/** The leading scenes plus every scene a start thread moves on to by itself. */
export function startScenes(work: EntryWork): string[] {
  const objects = (work.objects ?? []) as unknown as WorkObject[];
  const sceneIds = ((work.scenes ?? []) as Array<{ id: string }>).map((scene) => scene.id);
  const parsed = new Map(objects.map((object) => [object, threadsOf(object)]));
  const found = new Set(sceneIds.slice(0, LEADING_SCENES));
  const queue = [...found];
  for (let scene = queue.shift(); scene !== undefined; scene = queue.shift()) {
    const threads = sceneThreadsOf(objects, parsed, scene);
    for (const thread of threads) {
      const hat = thread.blocks[0]?.type;
      if (hat !== 'when_scene_start' && !(hat === 'when_run_button_click' && scene === sceneIds[0])) continue;
      const exit = exitFrom(thread.blocks.slice(1), scene, threads, sceneIds);
      const target = exit && sceneAfter(exit, scene, sceneIds);
      if (target && !found.has(target)) { found.add(target); queue.push(target); }
    }
  }
  return sceneIds.filter((id) => found.has(id));
}

/** Hats that wait for the viewer. */
const INPUT_HATS = new Set([
  'when_object_click', 'when_object_click_canceled', 'when_some_key_pressed', 'mouse_clicked', 'mouse_click_cancled',
]);

/**
 * Leading scenes that are not an ending: an ending is a later scene that
 * neither moves on by itself nor waits for input.
 */
export function overlayScenes(work: EntryWork): string[] {
  const objects = (work.objects ?? []) as unknown as WorkObject[];
  const sceneIds = ((work.scenes ?? []) as Array<{ id: string }>).map((scene) => scene.id);
  const parsed = new Map(objects.map((object) => [object, threadsOf(object)]));
  return sceneIds.slice(0, LEADING_SCENES).filter((scene, at) => {
    if (at === 0) return true;
    const threads = sceneThreadsOf(objects, parsed, scene);
    const leaves = threads.some((thread) =>
      thread.blocks[0]?.type === 'when_scene_start' && exitFrom(thread.blocks.slice(1), scene, threads, sceneIds) !== null);
    const input = threads.some((thread) => INPUT_HATS.has(thread.blocks[0]?.type ?? ''));
    return leaves || input;
  });
}

/** The object's name, text and picture names. */
export function ownTexts(object: WorkObject): string[] {
  const texts: unknown[] = [object.name, object.entity?.text, ...(object.sprite?.pictures ?? []).map((picture) => picture.name)];
  return texts.filter((text): text is string => typeof text === 'string');
}

/** True when the object itself is a request for a like. */
export function asksForLike(object: WorkObject): boolean {
  return ownTexts(object).some((text) => LIKE_REQUEST.test(text));
}

/** Blocks run as statements, nested bodies included, value blocks excluded. */
function* statementsOf(blocks: Block[]): Generator<Block> {
  for (const block of blocks) {
    if (!isBlock(block)) continue;
    yield block;
    for (const body of block.statements ?? []) yield* statementsOf(body ?? []);
  }
}

/** Threads Entry runs: those under a hat block. */
function liveThreads(threads: Block[][]): Block[][] {
  return threads.filter((thread) => /^(when_|mouse_click)/.test(thread[0]?.type ?? ''));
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

/** Blocks a short cut scene may run before it moves on. */
const PASSIVE = new Set([
  'wait_second', 'show', 'hide', 'dialog', 'dialog_time', 'remove_dialog',
  'sound_something_with_block', 'sound_something_wait_with_block', 'sound_something_second_with_block',
  'sound_something_second_wait_with_block', 'sound_from_to', 'sound_from_to_and_wait',
  'change_effect_amount', 'add_effect_amount', 'erase_all_effects', 'change_to_some_shape', 'change_to_next_shape',
  'change_scale_size', 'set_scale_size', 'move_x', 'move_y', 'locate_xy', 'locate_x', 'locate_y', 'rotate_relative',
  'repeat_basic',
]);

/**
 * The scene change a scene-start thread reaches after passive blocks only, or
 * null when it does anything else first.
 */
function passiveExit(thread: Thread, scene: string, threads: Thread[], sceneIds: string[]): Block | null {
  const body = thread.blocks.slice(1);
  const at = body.findIndex((block) => exitFrom([block], scene, threads, sceneIds) !== null);
  if (at < 0) return null;
  for (const block of statementsOf(body.slice(0, at))) if (!PASSIVE.has(block.type)) return null;
  const exit = body[at]!;
  return SCENE_CHANGES.has(exit.type) || exit.type === 'message_cast' || exit.type === 'message_cast_wait'
    ? exitFrom([exit], scene, threads, sceneIds)
    : null;
}

/** A copy of a scene-change block with only what it needs. */
function sceneChange(block: Block): Block {
  return { type: block.type, params: [...(block.params ?? [])], statements: [] };
}

/** Scenes changed by `skipLikePrompts`, by kind. */
export interface SkippedPrompts {
  /** Gates that held the work until it was restarted. */
  gates: number;
  /** Animations and short cut scenes that would have moved on by themselves. */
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
  const starts = new Set(startScenes(work));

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

      // An animation that ends by leaving the scene, or a short cut scene at
      // the start showing a like request.
      let exit: Block | null = null;
      for (const animation of animations) {
        const end = findRun(animation, thread.blocks);
        if (end < 0) continue;
        exit = exitFrom(thread.blocks.slice(end), scene, threads, sceneIds);
        if (exit) break;
      }
      if (!exit && starts.has(scene) && objects.some((object) => object.scene === scene && asksForLike(object))) {
        exit = passiveExit(thread, scene, threads, sceneIds);
      }
      if (!exit) continue;
      thread.blocks.splice(1, thread.blocks.length - 1, sceneChange(exit));
      changed.add(thread.object);
      timed.add(scene);
      redirect(scene, sceneAfter(exit, scene, sceneIds)!);
    }
  }

  for (const object of changed) object.script = JSON.stringify(parsed.get(object));
  return { gates: gates.size, timed: timed.size, redirects };
}

// ---------------------------------------------------------------------------
//  Overlays
// ---------------------------------------------------------------------------
const WRITES = new Set(['text_write', 'text_append', 'text_prepend', 'dialog', 'dialog_time']);
const LITERALS = new Set(['text', 'number']);

/** True when every text the threads write mentions a like, and no function is called. */
function writesOnlyLikes(threads: Block[][]): boolean {
  for (const block of walk(threads.flat())) {
    if (block.type.startsWith('func_')) return false;
    if (!WRITES.has(block.type)) continue;
    const value = block.params?.[0];
    if (!isBlock(value)) return false;
    const words = [...walk([value])]
      .filter((part) => LITERALS.has(part.type))
      .map((part) => String(part.params?.[0] ?? ''))
      .join(' ');
    if (!LIKE_WORDS.test(words)) return false;
  }
  return true;
}

/** True when some block of `threads` names `id`. */
function names(threads: Block[][], id: string): boolean {
  for (const block of walk(threads.flat())) if ((block.params ?? []).includes(id)) return true;
  return false;
}

/**
 * Hides objects in `overlayScenes` that only ask for a like, in place,
 * and returns their ids. Their scripts keep running: shows become hides and
 * speech becomes the same wait, so nothing else in the work changes.
 */
export function hideLikeOverlays(work: EntryWork): string[] {
  const objects = (work.objects ?? []) as unknown as WorkObject[];
  const starts = new Set(overlayScenes(work));
  const parsed = new Map(objects.map((object) => [object, threadsOf(object)]));
  const overlays = objects.filter((object) =>
    starts.has(object.scene) && asksForLike(object) && writesOnlyLikes(liveThreads(parsed.get(object)!)));
  const others = objects.filter((object) => !overlays.includes(object));
  const hidden = overlays.filter((object) => !others.some((other) => names(parsed.get(other)!, object.id)));

  for (const object of hidden) {
    const threads = parsed.get(object)!;
    for (const block of walk(threads.flat())) {
      if (block.type === 'show' || block.type === 'dialog') {
        block.type = 'hide';
        block.params = [null];
      } else if (block.type === 'dialog_time') {
        block.type = 'wait_second';
        block.params = [block.params?.[1] ?? null, null];
      }
    }
    object.script = JSON.stringify(threads);
    object.entity = { ...object.entity, visible: false };
  }
  return hidden.map((object) => object.id);
}
