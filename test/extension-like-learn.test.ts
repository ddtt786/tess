/** Learning like prompts at start: candidate scenes, abstraction and cross-check. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { findCandidates, renderLearned, startScenes, survey } from '../packages/extension/like-learn.ts';
import { BUILT_IN_ANIMATIONS as BUILT_IN, revivePattern, skipLikePrompts, type BlockPattern } from '../packages/extension/src/page/like-prompt.ts';

type B = Record<string, unknown>;
const block = (type: string, ...params: unknown[]): B => ({ type, params });
const text = (value: string): B => ({ type: 'text', params: [value] });
const hat = (type = 'when_scene_start'): B => ({ type, params: [null] });
const timerHold = (seconds: string, exit: B = block('start_neighbor_scene', 'next', null)): B[] => [
  hat(),
  block('choose_project_timer_action', null, 'START', null, null),
  block('wait_until_true', block('boolean_basic_operator', text(seconds), 'LESS_OR_EQUAL', block('get_project_timer_value', null, null)), null),
  block('choose_project_timer_action', null, 'RESET', null, null),
  exit,
];

interface Obj { id: string; name: string; scene: string; threads: B[][] }
function work(id: string, objects: Obj[], scenes = ['s1', 's2', 's3']) {
  return {
    id, name: id, thumb: null,
    scenes: scenes.map((scene) => ({ id: scene, name: scene })),
    variables: [{ id: 'list', name: 'list', variableType: 'list', isRealTime: true }],
    messages: [], functions: [], tables: [],
    objects: objects.map((object) => ({
      id: object.id, name: object.name, scene: object.scene, objectType: 'sprite', script: JSON.stringify(object.threads),
    })),
  } as never;
}
const asRun = (stored: unknown[]) => stored.map((part) => revivePattern(part as never) as BlockPattern);

test('start scenes are the leading ones and those reached by themselves', () => {
  const entry = work('w', [
    { id: 'a', name: 'a', scene: 's2', threads: [[hat(), block('start_scene', 's4', null)]] },
  ], ['s1', 's2', 's3', 's4', 's5']);
  assert.deepEqual(startScenes(entry), ['s1', 's2', 's4']);
});

test('a timed scene asking for a like is learned with its delay freed', () => {
  const entry = work('w1', [
    { id: 'like', name: '좋아요 누르는 시간', scene: 's1', threads: [] },
    { id: 'timer', name: 'timer', scene: 's1', threads: [timerHold('11')] },
  ]);
  const [candidate] = findCandidates(entry, BUILT_IN);
  assert.ok(candidate?.run);
  assert.deepEqual(candidate.signals, ['좋아요 누르는 시간']);

  const other = work('w2', [{ id: 'timer', name: 'x', scene: 's1', threads: [timerHold('5', block('start_scene', 's3', null))] }]);
  assert.deepEqual(skipLikePrompts(other, [asRun(candidate.run)]).redirects, [[0, 2]]);
});

test('scenes without like text, or that never leave, teach nothing', () => {
  const plain = work('w', [{ id: 'timer', name: 'timer', scene: 's1', threads: [timerHold('11')] }]);
  assert.deepEqual(findCandidates(plain, BUILT_IN), []);
  const stays = work('w', [{ id: 'like', name: '좋아요', scene: 's1', threads: [timerHold('11').slice(0, -1)] }]);
  assert.equal(findCandidates(stays, BUILT_IN)[0]?.reason, '장면을 떠나지 않음');
});

test('a run that would skip a scene with no like text elsewhere is rejected', () => {
  const learnFrom = work('w1', [{ id: 'like', name: '하트', scene: 's1', threads: [timerHold('11')] }]);
  const innocent = work('w2', [{ id: 'intro', name: 'intro', scene: 's1', threads: [timerHold('3')] }]);
  const result = survey([learnFrom, innocent], [], BUILT_IN);
  assert.equal(result.learned.length, 0);
  assert.deepEqual(result.rejected, [{ source: 'w1', hits: ['w2#0'] }]);
  assert.equal(survey([learnFrom], [], BUILT_IN).learned.length, 1);
});

test('known runs are not learned again and the module round-trips', () => {
  const entry = work('w1', [{ id: 'like', name: '좋아요', scene: 's1', threads: [timerHold('11')] }]);
  const { learned } = survey([entry], [], BUILT_IN);
  assert.equal(learned.length, 1);
  assert.equal(survey([entry], learned, BUILT_IN).learned.length, 0);
  assert.match(renderLearned(learned), /export const LEARNED_PROMPTS: LearnedPrompt\[\] = \[\n  \{"source":"w1"/);
});

test('a gate on a real-time list counts as shared', () => {
  const entry = work('w', [{
    id: 'g', name: 'g', scene: 's2', threads: [[hat(), {
      type: 'if_else',
      params: [block('is_included_in_list', null, 'list', null, block('get_nickname'), null), null, null],
      statements: [[block('start_neighbor_scene', 'next', null)], [block('add_value_to_list', block('get_nickname'), 'list', null)]],
    }]],
  }]);
  assert.deepEqual(skipLikePrompts(entry).redirects, [[1, 2]]);
});
