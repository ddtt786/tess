/**
 * @fileoverview Finds like prompts at the start of works that `skipLikePrompts`
 * does not cover yet, and turns the timed ones into new animation runs.
 *
 * A scene is a candidate when it is reached at start and its objects, pictures,
 * sounds or texts ask for a like. Its scene-start thread that leaves the scene
 * is abstracted (ids, counts and waits freed; formula constants kept) into a
 * run that `skipLikePrompts` then matches by structure alone.
 */
import {
  ANIMATIONS,
  ANY,
  exitFrom,
  isBlock,
  revivePattern,
  sceneAfter,
  skipLikePrompts,
  storePattern,
  threadsOf,
  walk,
  type Block,
  type BlockPattern,
  type LearnedPrompt,
  type Pattern,
  type StoredBlockPattern,
  type Thread,
  type WorkObject,
} from './src/page/like-prompt.ts';
import type { EntryWork } from './src/page/entry-project.ts';

/** Words that ask the viewer for a like. */
export const LIKE_WORDS = /좋아요|좋댓|하트|북마크|[♥❤♡]|\blikes?\b/i;

/** Scenes counted as the start even when nothing leads there by itself. */
const LEADING_SCENES = 2;
/** Smallest learned run, in blocks. */
const MIN_RUN_BLOCKS = 3;
/** Blocks that keep a thread busy; a learned run needs one. */
const HOLDS = new Set([
  'wait_second', 'wait_until_true', 'repeat_basic', 'repeat_while_true',
  'sound_something_wait_with_block', 'sound_something_second_wait_with_block', 'sound_from_to_and_wait',
  'dialog_time',
]);
const ASSET_GETTERS = new Set(['get_pictures', 'get_sounds']);
const LITERALS = new Set(['number', 'text']);

interface SpriteAsset {
  id?: string;
  name?: string;
}
interface FullObject extends WorkObject {
  name?: string;
  entity?: { text?: unknown };
  sprite?: { pictures?: SpriteAsset[]; sounds?: SpriteAsset[] };
}

export interface Candidate {
  /** Work id. */
  source: string;
  scene: number;
  sceneName: string;
  /** Texts in the scene that ask for a like. */
  signals: string[];
  /** Learned run, or null with `reason` when none could be taken. */
  run: StoredBlockPattern[] | null;
  reason?: string;
}

// ---------------------------------------------------------------------------
//  Scenes and signals
// ---------------------------------------------------------------------------
function sceneIdsOf(work: EntryWork): string[] {
  return ((work.scenes ?? []) as Array<{ id: string }>).map((scene) => scene.id);
}

function objectsOf(work: EntryWork): FullObject[] {
  return (work.objects ?? []) as unknown as FullObject[];
}

function sceneThreads(work: EntryWork, scene: string): Thread[] {
  return objectsOf(work)
    .filter((object) => object.scene === scene)
    .flatMap((object) => threadsOf(object).map((blocks) => ({ object, blocks })));
}

/** The leading scenes plus every scene a start thread moves on to by itself. */
export function startScenes(work: EntryWork): string[] {
  const sceneIds = sceneIdsOf(work);
  const found = new Set(sceneIds.slice(0, LEADING_SCENES));
  const queue = [...found];
  for (let scene = queue.shift(); scene !== undefined; scene = queue.shift()) {
    const threads = sceneThreads(work, scene);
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

/** Texts of a scene that match `LIKE_WORDS`, deduplicated and clipped. */
export function likeSignals(work: EntryWork, scene: string): string[] {
  const texts: unknown[] = [];
  for (const object of objectsOf(work)) {
    if (object.scene !== scene) continue;
    texts.push(object.name, object.entity?.text);
    for (const asset of [...(object.sprite?.pictures ?? []), ...(object.sprite?.sounds ?? [])]) texts.push(asset.name);
    for (const thread of threadsOf(object)) {
      for (const block of walk(thread)) {
        if (block.type === 'text') texts.push(block.params?.[0]);
      }
    }
  }
  const hits = texts
    .filter((text): text is string => typeof text === 'string' && LIKE_WORDS.test(text))
    .map((text) => text.replace(/\s+/g, ' ').trim().slice(0, 40));
  return [...new Set(hits)];
}

// ---------------------------------------------------------------------------
//  Abstraction
// ---------------------------------------------------------------------------
interface Ids {
  variables: Set<string>;
  others: Set<string>;
  refs: Map<string, string>;
}

function idsOf(work: EntryWork): Ids {
  const variables = new Set(((work.variables ?? []) as Array<{ id: string }>).map((variable) => variable.id));
  const others = new Set<string>();
  const add = (items: unknown) => {
    for (const item of (items ?? []) as Array<{ id?: unknown }>) if (typeof item?.id === 'string') others.add(item.id);
  };
  add(work.scenes); add(work.messages); add(work.functions); add(work.tables); add(work.objects);
  for (const object of objectsOf(work)) { add(object.sprite?.pictures); add(object.sprite?.sounds); }
  return { variables, others, refs: new Map() };
}

class Unlearnable extends Error {}

function abstractValue(value: unknown, parent: string, ids: Ids): Pattern {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    if (ids.variables.has(value)) {
      if (!ids.refs.has(value)) ids.refs.set(value, `v${ids.refs.size}`);
      return { ref: ids.refs.get(value)! };
    }
    return ids.others.has(value) ? ANY : value;
  }
  if (!isBlock(value)) return ANY;
  if (ASSET_GETTERS.has(value.type)) return ANY;
  if (LITERALS.has(value.type)) {
    const literal = value.params?.[0];
    const isNumber = literal !== '' && literal !== null && Number.isFinite(Number(literal));
    return parent === 'calc_basic' && isNumber ? { t: ['number', 'text'], p: [Number(literal)] } : ANY;
  }
  return abstractBlock(value, ids);
}

function abstractBlock(block: Block, ids: Ids): BlockPattern {
  if (block.type.startsWith('func_')) throw new Unlearnable('함수 호출이 들어 있음');
  const pattern: BlockPattern = { t: block.type };
  const params = block.params ?? [];
  if (params.length) pattern.p = params.map((value) => abstractValue(value, block.type, ids));
  const bodies = (block.statements ?? []).map((body) => body ?? []);
  if (bodies.some((body) => body.length)) pattern.s = bodies.map((body) => body.map((inner) => abstractBlock(inner, ids)));
  return pattern;
}

function countBlocks(pattern: Pattern): number {
  if (pattern === null || typeof pattern !== 'object' || !('t' in pattern)) return 0;
  return 1
    + (pattern.p ?? []).reduce<number>((sum, part) => sum + countBlocks(part), 0)
    + (pattern.s ?? []).flat().reduce<number>((sum, part) => sum + countBlocks(part), 0);
}

function holds(pattern: Pattern): boolean {
  if (pattern === null || typeof pattern !== 'object' || !('t' in pattern)) return false;
  const types = Array.isArray(pattern.t) ? pattern.t : [pattern.t];
  return types.some((type) => HOLDS.has(type)) || (pattern.p ?? []).some(holds) || (pattern.s ?? []).flat().some(holds);
}

/**
 * The run before a scene-start thread leaves the scene, abstracted; leading
 * waits are dropped so a different delay still matches.
 */
export function learnRun(work: EntryWork, scene: string, thread: Thread): BlockPattern[] | string {
  if (thread.blocks[0]?.type !== 'when_scene_start') return '장면 시작 스레드가 아님';
  const sceneIds = sceneIdsOf(work);
  const threads = sceneThreads(work, scene);
  const body = thread.blocks.slice(1);
  const at = body.findIndex((block) => exitFrom([block], scene, threads, sceneIds) !== null);
  if (at < 0) return '장면을 떠나지 않음';
  let start = 0;
  while (start < at && body[start]!.type === 'wait_second') start += 1;
  const blocks = body.slice(start, at);
  let run: BlockPattern[];
  try {
    const ids = idsOf(work);
    run = blocks.map((block) => abstractBlock(block, ids));
  } catch (error) {
    if (error instanceof Unlearnable) return error.message;
    throw error;
  }
  if (run.reduce((sum, part) => sum + countBlocks(part), 0) < MIN_RUN_BLOCKS) return '떠나기 전 블록이 너무 적음';
  if (!run.some(holds)) return '기다리는 블록이 없음';
  return run;
}

// ---------------------------------------------------------------------------
//  Survey
// ---------------------------------------------------------------------------
function redirected(work: EntryWork, animations: BlockPattern[][]): Set<number> {
  return new Set(skipLikePrompts(structuredClone(work), animations).redirects.map(([from]) => from));
}

/** Uncovered like prompts at the start of one work, with a run where one can be learned. */
export function findCandidates(work: EntryWork, animations: BlockPattern[][] = ANIMATIONS): Candidate[] {
  const sceneIds = sceneIdsOf(work);
  const scenes = (work.scenes ?? []) as Array<{ id: string; name?: string }>;
  const covered = redirected(work, animations);
  const candidates: Candidate[] = [];
  for (const scene of startScenes(work)) {
    const index = sceneIds.indexOf(scene);
    if (covered.has(index)) continue;
    const signals = likeSignals(work, scene);
    if (!signals.length) continue;
    const candidate: Candidate = {
      source: String(work.id), scene: index, sceneName: String(scenes[index]?.name ?? ''), signals, run: null,
    };
    const reasons: string[] = [];
    for (const thread of sceneThreads(work, scene)) {
      if (thread.blocks[0]?.type !== 'when_scene_start') continue;
      const run = learnRun(work, scene, thread);
      if (typeof run === 'string') { reasons.push(run); continue; }
      if (!redirected(work, [...animations, run]).has(index)) { reasons.push('학습한 묶음이 장면을 건너뛰지 못함'); continue; }
      candidate.run = run.map((part) => storePattern(part) as StoredBlockPattern);
      break;
    }
    if (!candidate.run) candidate.reason = [...new Set(reasons)].join(', ') || '장면 시작 스레드가 없음';
    candidates.push(candidate);
  }
  return candidates;
}

export interface SurveyResult {
  /** Uncovered like prompts found, learned or not. */
  candidates: Candidate[];
  /** New prompts that passed the cross-check, ready to store. */
  learned: LearnedPrompt[];
  /** Learned runs dropped because they would skip a scene with no like text. */
  rejected: Array<{ source: string; hits: string[] }>;
}

/**
 * Learns from every work, then drops any run that would also skip a scene in
 * another surveyed work that never asks for a like.
 */
export function survey(works: EntryWork[], known: LearnedPrompt[] = [], animations: BlockPattern[][] = ANIMATIONS): SurveyResult {
  const seen = new Set(known.map((prompt) => JSON.stringify(prompt.run)));
  const candidates: Candidate[] = [];
  const fresh: LearnedPrompt[] = [];
  for (const work of works) {
    for (const candidate of findCandidates(work, animations)) {
      candidates.push(candidate);
      const key = JSON.stringify(candidate.run);
      if (!candidate.run || seen.has(key)) continue;
      seen.add(key);
      fresh.push({ source: candidate.source, run: candidate.run });
    }
  }
  const baselines = works.map((work) => redirected(work, animations));
  const learned: LearnedPrompt[] = [];
  const rejected: SurveyResult['rejected'] = [];
  for (const prompt of fresh) {
    const run = revive(prompt.run);
    const hits: string[] = [];
    works.forEach((work, at) => {
      const sceneIds = sceneIdsOf(work);
      for (const index of redirected(work, [...animations, run])) {
        if (baselines[at]!.has(index) || likeSignals(work, sceneIds[index]!).length) continue;
        hits.push(`${String(work.id)}#${index}`);
      }
    });
    if (hits.length) rejected.push({ source: prompt.source, hits });
    else learned.push(prompt);
  }
  return { candidates, learned, rejected };
}

function revive(run: StoredBlockPattern[]): BlockPattern[] {
  return run.map((part) => revivePattern(part) as BlockPattern);
}

/** Source of `src/page/like-learned.ts` holding `prompts`. */
export function renderLearned(prompts: LearnedPrompt[]): string {
  const body = prompts.map((prompt) => `  ${JSON.stringify(prompt)},`).join('\n');
  return `/**
 * @fileoverview Timed like prompts added by \`packages/extension/like-survey.ts\`.
 * Generated file: run \`pnpm like-survey --write\` to update it.
 */
import type { LearnedPrompt } from './like-prompt.ts';

export const LEARNED_PROMPTS: LearnedPrompt[] = [${body ? `\n${body}\n` : ''}];
`;
}
