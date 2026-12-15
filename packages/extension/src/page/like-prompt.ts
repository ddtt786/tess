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
  objectType?: string;
  entity?: { text?: unknown; visible?: boolean };
  sprite?: { pictures?: Array<{ id?: string; name?: string }>; sounds?: Array<{ name?: string }> };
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

/** Threads started by `block`: handlers of a cast message, or clone starts of a created clone. */
export function startedBy(block: Block, threads: Thread[], owner?: WorkObject): Thread[] {
  if (block.type === 'message_cast' || block.type === 'message_cast_wait') {
    const message = block.params?.[0];
    return threads.filter((thread) => thread.blocks[0]?.type === 'when_message_cast' && thread.blocks[0].params?.[1] === message);
  }
  if (block.type === 'create_clone') {
    const target = block.params?.[0] === 'self' ? owner?.id : block.params?.[0];
    return threads.filter((thread) => thread.blocks[0]?.type === 'when_clone_start' && thread.object.id === target);
  }
  return [];
}

/**
 * The first scene change reached from `blocks`, following messages cast there and
 * clones created there to their threads in the same scene. `owner` runs `blocks`.
 */
export function exitFrom(
  blocks: Block[], scene: string, threads: Thread[], sceneIds: string[], seen = new Set<string>(), owner?: WorkObject,
): Block | null {
  for (const block of walk(blocks)) {
    if (SCENE_CHANGES.has(block.type)) {
      const target = sceneAfter(block, scene, sceneIds);
      if (target && target !== scene) return block;
    }
    for (const thread of startedBy(block, threads, owner)) {
      const key = `${thread.object.id}:${threads.indexOf(thread)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const found = exitFrom(thread.blocks.slice(1), scene, threads, sceneIds, seen, thread.object);
      if (found) return found;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
//  Start of a work
// ---------------------------------------------------------------------------
/** Words that mention a like. */
export const LIKE_WORDS = /좋아요|좋댓|좋관|좋북|좋\s*[&+]\s*[관북]|관심\s*작품|하트|북마크|[♥❤♡]|\blikes?\b/i;
/** Wording that asks the viewer to like or bookmark the work. */
export const LIKE_REQUEST =
  /(좋아요|좋댓|좋관|좋북|좋\s*[&+]\s*[관북]|관심\s*작품|북마크)[^]{0,15}?(눌러|누르|부탁|꾹|해\s*주|좀|필수|요청)|(좋아요|북마크|관심\s*작품)\s*(와|과|랑|하고|&|,|\/)\s*(좋아요|북마크|관심\s*작품)/i;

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
/** Blocks a short cut scene may run before it moves on. */
const PASSIVE = new Set([
  'wait_second', 'show', 'hide', 'dialog', 'dialog_time', 'remove_dialog',
  'sound_something_with_block', 'sound_something_wait_with_block', 'sound_something_second_with_block',
  'sound_something_second_wait_with_block', 'sound_from_to', 'sound_from_to_and_wait',
  'sound_silent_all', 'sound_volume_set', 'sound_volume_change', 'read_text', 'read_text_wait_with_block',
  'change_effect_amount', 'add_effect_amount', 'erase_all_effects', 'change_to_some_shape', 'change_to_next_shape',
  'change_scale_size', 'set_scale_size', 'stretch_scale_size', 'move_x', 'move_y', 'locate_xy', 'locate_x', 'locate_y',
  'locate', 'rotate_relative', 'rotate_absolute', 'direction_absolute', 'change_object_index',
  'text_write', 'text_append', 'text_prepend', 'text_change_font_color', 'text_change_bg_color',
  'repeat_basic', 'delete_clone',
]);
const VARIABLE_WRITES = new Set(['set_variable', 'change_variable']);
const STOPS = new Set(['stop_object']);
const CARRIERS = new Set(['message_cast', 'message_cast_wait', 'create_clone']);
/** Loops that only keep something moving; quiet beside the way out, never on it. */
const LOOPS = new Set(['repeat_inf', 'repeat_while_true']);

/** Variables of each scene that nothing outside that scene reads or writes. */
function sceneVariables(work: EntryWork, objects: WorkObject[], parsed: Map<WorkObject, Block[][]>): Map<string, Set<string>> {
  const variables = ((work.variables ?? []) as unknown as WorkVariable[]).map((variable) => variable.id);
  const known = new Set(variables);
  const scenesOf = new Map<string, Set<string>>();
  for (const object of objects) {
    for (const block of walk(parsed.get(object)!.flat())) {
      for (const param of block.params ?? []) {
        if (typeof param === 'string' && known.has(param)) {
          if (!scenesOf.has(param)) scenesOf.set(param, new Set());
          scenesOf.get(param)!.add(object.scene);
        }
      }
    }
  }
  const functions = JSON.stringify(work.functions ?? []);
  const local = new Map<string, Set<string>>();
  for (const [id, scenes] of scenesOf) {
    if (scenes.size !== 1 || functions.includes(id)) continue;
    const [scene] = scenes;
    if (!local.has(scene!)) local.set(scene!, new Set());
    local.get(scene!)!.add(id);
  }
  return local;
}

/** Tells whether a block only shows something: no state other than the scene's own variables changes. */
type Quiet = (block: Block, owner: WorkObject) => boolean;

function quietIn(threads: Thread[], local: ReadonlySet<string>): Quiet {
  const known = new Map<Thread, boolean>();
  const quietThread = (thread: Thread): boolean => {
    const seen = known.get(thread);
    if (seen !== undefined) return seen;
    known.set(thread, true);
    const result = [...statementsOf(thread.blocks.slice(1))].every((part) => quiet(part, thread.object));
    known.set(thread, result);
    return result;
  };
  const quiet: Quiet = (block, owner) => {
    if (PASSIVE.has(block.type) || LOOPS.has(block.type)) return true;
    if (block.type === 'stop_object') return block.params?.[0] === 'otherThread';
    if (VARIABLE_WRITES.has(block.type)) return local.has(block.params?.[0] as string);
    return CARRIERS.has(block.type) && startedBy(block, threads, owner).every(quietThread);
  };
  return quiet;
}

/**
 * True when `blocks` leave the scene after quiet blocks only, following the
 * threads a cast message or created clone starts: the one that leaves must be
 * quiet up to its exit, the others quiet throughout.
 */
function leadsQuietly(
  blocks: Block[], owner: WorkObject, scene: string, threads: Thread[], sceneIds: string[], quiet: Quiet, seen = new Set<Thread>(),
): boolean {
  for (const block of blocks) {
    if (!isBlock(block)) continue;
    if (SCENE_CHANGES.has(block.type)) {
      const target = sceneAfter(block, scene, sceneIds);
      if (target && target !== scene) return true;
    }
    if (CARRIERS.has(block.type)) {
      const started = startedBy(block, threads, owner).filter((thread) => !seen.has(thread));
      for (const thread of started) seen.add(thread);
      const leaving = started.filter((thread) => exitFrom(thread.blocks.slice(1), scene, threads, sceneIds, new Set(), thread.object));
      const rest = started.filter((thread) => !leaving.includes(thread));
      if (!rest.every((thread) => [...statementsOf(thread.blocks.slice(1))].every((part) => quiet(part, thread.object)))) return false;
      if (leaving.length) {
        return leaving.some((thread) => leadsQuietly(thread.blocks.slice(1), thread.object, scene, threads, sceneIds, quiet, seen));
      }
      continue;
    }
    if (LOOPS.has(block.type) || exitFrom([block], scene, threads, sceneIds, new Set(), owner)) return false;
    if (![...statementsOf([block])].every((part) => quiet(part, owner))) return false;
  }
  return false;
}

/**
 * The scene change a start thread reaches after quiet blocks only, or null
 * when it does anything else first.
 */
function passiveExit(thread: Thread, scene: string, threads: Thread[], sceneIds: string[], quiet: Quiet): Block | null {
  const body = thread.blocks.slice(1);
  if (body.length === 1 && SCENE_CHANGES.has(body[0]!.type)) return null;
  return leadsQuietly(body, thread.object, scene, threads, sceneIds, quiet)
    ? exitFrom(body, scene, threads, sceneIds, new Set(), thread.object)
    : null;
}

/** A copy of a scene-change block with only what it needs. */
function sceneChange(block: Block): Block {
  return { type: block.type, params: [...(block.params ?? [])], statements: [] };
}

const VIEWER = new Set(['get_nickname', 'get_user_name']);

/** The shared list a condition looks the viewer up in, and whether it asks for absence. */
function lookup(condition: unknown, shared: ReadonlySet<string>): { list: string; absent: boolean } | null {
  if (!isBlock(condition)) return null;
  if (condition.type === 'boolean_not') {
    const inner = lookup(condition.params?.[1], shared);
    return inner && { list: inner.list, absent: !inner.absent };
  }
  if (condition.type === 'boolean_and_or') {
    // "on the list or <anything>" still lets returning viewers through; "not on it and <anything>" still holds the rest.
    const absent = condition.params?.[1] === 'AND';
    for (const side of [condition.params?.[0], condition.params?.[2]]) {
      const found = lookup(side, shared);
      if (found && found.absent === absent) return found;
    }
    return null;
  }
  const list = condition.params?.[1];
  const who = condition.params?.[3];
  return condition.type === 'is_included_in_list' && typeof list === 'string' && shared.has(list) && isBlock(who) && VIEWER.has(who.type)
    ? { list, absent: false }
    : null;
}

function addsViewer(block: Block, list: string): boolean {
  const who = block.params?.[0];
  return block.type === 'add_value_to_list' && block.params?.[1] === list && isBlock(who) && VIEWER.has(who.type);
}

/** True when `blocks`, or a thread they start, run a block that `test` accepts. */
function reaches(blocks: Block[], threads: Thread[], owner: WorkObject, test: (block: Block) => boolean, seen = new Set<Thread>()): boolean {
  for (const block of walk(blocks)) {
    if (test(block)) return true;
    for (const thread of startedBy(block, threads, owner)) {
      if (seen.has(thread)) continue;
      seen.add(thread);
      if (reaches(thread.blocks.slice(1), threads, thread.object, test, seen)) return true;
    }
  }
  return false;
}

/**
 * The scene change of a gate: a start thread that goes on when the viewer is on
 * a shared list, and otherwise adds them and stays. The held path may do
 * anything when the scene asks for a like, since returning viewers never run
 * it; otherwise it must be quiet. Null for anything else.
 */
function gateExit(
  thread: Thread, scene: string, threads: Thread[], sceneIds: string[], shared: ReadonlySet<string>, quiet: Quiet, asks: boolean,
): Block | null {
  const body = thread.blocks.slice(1);
  const at = body.findIndex((block) => (block.type === '_if' || block.type === 'if_else') && lookup(block.params?.[0], shared));
  if (at < 0) return null;
  const isQuiet = (block: Block) => quiet(block, thread.object);
  const exitOf = (blocks: Block[]) => exitFrom(blocks, scene, threads, sceneIds, new Set(), thread.object);
  if (![...statementsOf(body.slice(0, at))].every(isQuiet)) return null;

  const gate = body[at]!;
  const after = body.slice(at + 1);
  const { list, absent } = lookup(gate.params?.[0], shared)!;
  // Adds the viewer and stays.
  const holds = (blocks: Block[]) => reaches(blocks, threads, thread.object, (block) => addsViewer(block, list)) && !exitOf(blocks) &&
    (asks || [...statementsOf(blocks)].every((block) => addsViewer(block, list) || STOPS.has(block.type) || isQuiet(block)));
  // Quiet blocks, then a block that leaves the scene.
  const leads = (blocks: Block[]) => {
    const end = blocks.findIndex((block) => exitOf([block]) !== null);
    return end >= 0 && [...statementsOf(blocks.slice(0, end))].every(isQuiet) ? exitOf([blocks[end]!]) : null;
  };
  const [first = [], second = []] = gate.statements ?? [];
  if (gate.type === 'if_else') {
    const [pass, fail] = absent ? [second, first] : [first, second];
    return holds([...fail, ...after]) ? leads(pass) : null;
  }
  if (!absent) return holds(after) ? leads(first) : null;
  return holds(first) && first.some((block) => STOPS.has(block.type)) ? leads(after) : null;
}

/** True when a picture of the object asks for a like. */
function likePicture(object: WorkObject, id: unknown): boolean {
  const picture = (object.sprite?.pictures ?? []).find((each) => each.id === id || each.name === id);
  return typeof picture?.name === 'string' && LIKE_REQUEST.test(picture.name);
}

/**
 * Drops a switch to a costume asking for a like, with the waits after it, when
 * the thread goes on afterwards. Returns whether anything was dropped.
 */
function dropLikeCards(blocks: Block[], object: WorkObject): boolean {
  let dropped = false;
  for (let at = 0; at < blocks.length; at += 1) {
    const block = blocks[at]!;
    if (!isBlock(block)) continue;
    for (const body of block.statements ?? []) if (body && dropLikeCards(body, object)) dropped = true;
    const picture = block.params?.[0];
    if (block.type !== 'change_to_some_shape' || !isBlock(picture) || !likePicture(object, picture.params?.[0])) continue;
    let end = at + 1;
    while (blocks[end]?.type === 'wait_second') end += 1;
    if (end === at + 1 || end >= blocks.length) continue;
    blocks.splice(at, end - at);
    at -= 1;
    dropped = true;
  }
  return dropped;
}

/** True when `blocks` show a like request: a like costume, a request text, or the requesting object itself. */
function showsRequest(blocks: Block[], object: WorkObject): boolean {
  return [...walk(blocks)].some((block) => {
    const picture = block.params?.[0];
    if (block.type === 'change_to_some_shape') return isBlock(picture) && likePicture(object, picture.params?.[0]);
    if (LITERALS.has(block.type)) return LIKE_REQUEST.test(String(block.params?.[0] ?? ''));
    return block.type === 'show' && asksForLike(object);
  });
}

/**
 * Takes the returning viewer's branch wherever a thread that adds the viewer to
 * a shared list shows a like request only to viewers not on it yet. Returns
 * whether anything changed.
 */
function passFirstPlay(blocks: Block[], object: WorkObject, shared: ReadonlySet<string>, thread: Block[]): boolean {
  let changed = false;
  for (let at = 0; at < blocks.length; at += 1) {
    const block = blocks[at]!;
    if (!isBlock(block)) continue;
    const found = (block.type === '_if' || block.type === 'if_else') ? lookup(block.params?.[0], shared) : null;
    const added = found && [...walk(thread)].some((part) => addsViewer(part, found.list));
    if (found && added) {
      const [first = [], second = []] = block.statements ?? [];
      const [present, absent] = block.type === 'if_else'
        ? (found.absent ? [second, first] : [first, second])
        : (found.absent ? [[], first] : [first, []]);
      if (showsRequest(absent, object) && !showsRequest(present, object)) {
        blocks.splice(at, 1, ...present);
        at += present.length - 1;
        changed = true;
        continue;
      }
    }
    for (const body of block.statements ?? []) if (body && passFirstPlay(body, object, shared, thread)) changed = true;
  }
  return changed;
}

/** True when the object is visible or something in its scripts shows it. */
function seenAtAll(object: WorkObject, threads: Block[][]): boolean {
  return object.entity?.visible !== false || [...walk(threads.flat())].some((block) => block.type === 'show');
}

/** True when a text the thread uses asks for a like. */
function threadAsks(thread: Thread): boolean {
  return [...walk(thread.blocks)].some((block) => LITERALS.has(block.type) && LIKE_REQUEST.test(String(block.params?.[0] ?? '')));
}

/** Scenes changed by `skipLikePrompts`, by kind. */
export interface SkippedPrompts {
  /** Gates that held the work until it was restarted. */
  gates: number;
  /** Animations, short cut scenes and costume cards that would have moved on by themselves. */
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
  const locals = sceneVariables(work, objects, parsed);
  const changed = new Set<WorkObject>();
  const gates = new Set<string>();
  const timed = new Set<string>();
  const redirects: Array<[number, number]> = [];
  const redirect = (from: string, to: string) => {
    const pair: [number, number] = [sceneIds.indexOf(from), sceneIds.indexOf(to)];
    if (!redirects.some(([a, b]) => a === pair[0] && b === pair[1])) redirects.push(pair);
  };
  const starts = new Set(startScenes(work));

  for (const scene of sceneIds) {
    const inScene = objects.filter((object) => object.scene === scene);
    const threads: Thread[] = inScene.flatMap((object) => parsed.get(object)!.map((blocks) => ({ object, blocks })));
    const quiet = quietIn(threads, locals.get(scene) ?? new Set());
    const asks = starts.has(scene) && inScene.some((object) => asksForLike(object) && seenAtAll(object, parsed.get(object)!));

    // Skipping the first scene outright also skips its other start threads, so only when they are quiet.
    const redirectFrom = (thread: Thread, exit: Block) => {
      const quietStart = threads.every((other) => other === thread || other.blocks[0]?.type !== 'when_run_button_click' ||
        [...statementsOf(other.blocks.slice(1))].every((part) => SCENE_CHANGES.has(part.type) || quiet(part, other.object)));
      if (scene !== sceneIds[0] || quietStart) redirect(scene, sceneAfter(exit, scene, sceneIds)!);
    };

    for (const thread of threads) {
      const hat = thread.blocks[0]?.type;
      const opens = hat === 'when_scene_start' || (hat === 'when_run_button_click' && scene === sceneIds[0]);
      if (!opens) continue;

      // A gate on a shared list.
      const onward = gateExit(thread, scene, threads, sceneIds, sharedLists, quiet, asks);
      if (onward) {
        thread.blocks.splice(1, thread.blocks.length - 1, sceneChange(onward));
        changed.add(thread.object);
        gates.add(scene);
        redirectFrom(thread, onward);
        continue;
      }
      // An animation that ends by leaving the scene, or a short cut scene at
      // the start asking for a like.
      let exit: Block | null = null;
      for (const animation of animations) {
        const end = findRun(animation, thread.blocks);
        if (end < 0) continue;
        exit = exitFrom(thread.blocks.slice(end), scene, threads, sceneIds, new Set(), thread.object);
        if (exit) break;
      }
      if (!exit && starts.has(scene) && (asks || threadAsks(thread))) exit = passiveExit(thread, scene, threads, sceneIds, quiet);
      if (!exit) continue;
      thread.blocks.splice(1, thread.blocks.length - 1, sceneChange(exit));
      changed.add(thread.object);
      timed.add(scene);
      redirectFrom(thread, exit);
    }

    // Like requests kept up for first-time viewers until they restart, and
    // costume cards asking for a like on the way through the start.
    if (!starts.has(scene)) continue;
    for (const thread of threads) {
      if (!/^(when_|mouse_click)/.test(thread.blocks[0]?.type ?? '')) continue;
      if (passFirstPlay(thread.blocks, thread.object, sharedLists, thread.blocks)) {
        changed.add(thread.object);
        gates.add(scene);
      }
      if (dropLikeCards(thread.blocks, thread.object)) {
        changed.add(thread.object);
        timed.add(scene);
      }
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
const CONDITIONS = new Set(['_if', 'if_else', 'repeat_while_true']);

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

/** True when a show in `blocks` runs only under a condition. */
function showsOnCondition(blocks: Block[], inside = false): boolean {
  for (const block of blocks) {
    if (!isBlock(block)) continue;
    if (inside && block.type === 'show') return true;
    const nested = inside || CONDITIONS.has(block.type);
    for (const body of block.statements ?? []) if (showsOnCondition(body ?? [], nested)) return true;
  }
  return false;
}

/**
 * True when the object is nothing but a like request: a text box whose text asks,
 * or a sprite whose name asks or whose pictures all mention likes; it takes no
 * input and is not shown on a condition.
 */
function likeCard(object: WorkObject, threads: Block[][]): boolean {
  const pictures = (object.sprite?.pictures ?? []).map((picture) => picture.name ?? '');
  const asks = object.objectType === 'textBox'
    ? typeof object.entity?.text === 'string' && LIKE_REQUEST.test(object.entity.text)
    : (typeof object.name === 'string' && LIKE_REQUEST.test(object.name)) ||
      (pictures.some((name) => LIKE_REQUEST.test(name)) && pictures.every((name) => LIKE_WORDS.test(name)));
  return asks &&
    !threads.some((thread) => INPUT_HATS.has(thread[0]?.type ?? '')) &&
    !threads.some((thread) => showsOnCondition(thread.slice(1))) &&
    writesOnlyLikes(threads);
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
  const overlays = objects.filter((object) => starts.has(object.scene) && likeCard(object, liveThreads(parsed.get(object)!)));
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
