/** Learning like prompts at start: candidate scenes, abstraction and cross-check. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { findCandidates, renderLearned, survey } from '../packages/extension/like-learn.ts';
import { BUILT_IN_ANIMATIONS as BUILT_IN, hideLikeOverlays, revivePattern, skipLikePrompts, startScenes, type BlockPattern } from '../packages/extension/src/page/like-prompt.ts';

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

// ---------------------------------------------------------------------------
const overlay = (name: string, threads: B[][], scene = 's1'): Obj => ({ id: name, name, scene, threads });
const objectOf = (entry: unknown, id: string) =>
  (entry as { objects: Array<{ id: string; script: string; entity?: { visible?: boolean } }> }).objects.find((object) => object.id === id)!;

test('an object at start that only asks for a like is hidden, its timing kept', () => {
  const entry = work('w', [
    overlay('좋아요 눌러주세요!', [[hat(), block('show', null), block('dialog_time', text('좋아요 부탁해요'), text('2'), 'speak'), block('hide', null)]]),
    overlay('player', [[hat(), block('move_x', text('1'), null)]]),
  ]);
  assert.deepEqual(hideLikeOverlays(entry), ['좋아요 눌러주세요!']);
  const like = objectOf(entry, '좋아요 눌러주세요!');
  assert.equal(like.entity?.visible, false);
  assert.deepEqual(JSON.parse(like.script)[0].map((b: B) => b.type), ['when_scene_start', 'hide', 'wait_second', 'hide']);
  assert.equal(objectOf(entry, 'player').entity?.visible, undefined);
});

test('like objects that write other text, are named by others, come later or end the work are kept', () => {
  const cases = [
    work('w', [overlay('좋아요 눌러주세요', [[hat(), block('text_write', text('점수'), null)]])]),
    work('w', [overlay('좋아요 눌러주세요', []), overlay('enemy', [[hat(), block('reach_something', null, '좋아요 눌러주세요', null)]])]),
    work('w', [overlay('좋아요 눌러주세요', [], 's3')]),
    work('w', [overlay('하트', [])]),
    work('w', [overlay('끝! 좋아요 눌러주세요', [[hat(), block('show', null)]], 's2')]),
  ];
  for (const entry of cases) assert.deepEqual(hideLikeOverlays(entry), []);
});

test('a short cut scene at start showing a like request moves straight on', () => {
  const cut = (name: string) => work('w', [
    overlay(name, [], 's2'),
    overlay('narrator', [[hat(), block('sound_something_wait_with_block', block('get_sounds', 'a'), null), block('start_neighbor_scene', 'next', null)]], 's2'),
  ]);
  assert.deepEqual(skipLikePrompts(cut('좋아요 꾹'), BUILT_IN), { gates: 0, timed: 1, redirects: [[1, 2]] });
  assert.deepEqual(skipLikePrompts(cut('엔트리봇'), BUILT_IN).redirects, []);
});

// ---------------------------------------------------------------------------
const set = (entry: unknown, id: string, props: Record<string, unknown>) =>
  Object.assign((entry as { objects: Array<{ id: string }> }).objects.find((object) => object.id === id)!, props);
const onward = () => block('start_neighbor_scene', 'next', null);

test('a cut scene at start that speaks a like request, counts down or fades out through a clone moves straight on', () => {
  const spoken = work('w', [overlay('title', [[hat(), block('read_text', text('님 좋아요 한번만 눌러주세요'), null), block('wait_second', text('4'), null), onward()]], 's1')]);
  assert.deepEqual(skipLikePrompts(spoken, BUILT_IN).redirects, [[0, 1]]);

  const countdown = (elsewhere: boolean) => {
    const entry = work('w', [
      overlay('좋아요 눌러주세요', [], 's2'),
      overlay('timer', [[hat(), block('change_variable', 'n', text('2'), null),
        { type: 'repeat_basic', params: [text('2'), null], statements: [[block('wait_second', text('1'), null), block('change_variable', 'n', text('-1'), null)]] },
        onward()]], 's2'),
      overlay('hud', elsewhere ? [[hat(), block('text_write', block('get_variable', 'n', null), null)]] : [], 's3'),
    ]);
    (entry as { variables: unknown[] }).variables.push({ id: 'n', name: 'n', variableType: 'variable' });
    return entry;
  };
  assert.deepEqual(skipLikePrompts(countdown(false), BUILT_IN).redirects, [[1, 2]]);
  assert.deepEqual(skipLikePrompts(countdown(true), BUILT_IN).redirects, []);

  const faded = work('w', [
    overlay('좋관을 누르지 않으시면 정상적인 플레이가 되지 않을 수 있습니다', [], 's2'),
    overlay('fade', [[hat(), block('sound_silent_all', null), block('wait_second', text('4'), null), block('create_clone', 'cover', null)]], 's2'),
    overlay('cover', [[hat('when_clone_start'), block('show', null),
      { type: 'repeat_basic', params: [text('100'), null], statements: [[block('add_effect_amount', 'transparency', text('-1'), null)]] },
      block('start_scene', 's1', null)]], 's2'),
  ]);
  assert.deepEqual(skipLikePrompts(faded, BUILT_IN).redirects, [[1, 0]]);
  assert.deepEqual(JSON.parse(objectOf(faded, 'fade').script)[0].map((b: B) => b.type), ['when_scene_start', 'start_scene']);
});

test('a costume asking for a like is dropped with its wait when the thread goes on, kept when it ends there', () => {
  const card = (rest: B[]) => {
    const entry = work('w', [overlay('title', [[hat('when_message_cast'), block('change_to_some_shape', block('get_pictures', 'p2'), null), block('wait_second', text('6.5'), null), ...rest]])]);
    set(entry, 'title', { sprite: { pictures: [{ id: 'p1', name: '메인화면' }, { id: 'p2', name: '좋아요와 관심 눌러줘' }] } });
    return entry;
  };
  const goesOn = card([block('message_cast', 'm', null)]);
  assert.equal(skipLikePrompts(goesOn, BUILT_IN).timed, 1);
  assert.deepEqual(JSON.parse(objectOf(goesOn, 'title').script)[0].map((b: B) => b.type), ['when_message_cast', 'message_cast']);
  const ends = card([]);
  assert.equal(skipLikePrompts(ends, BUILT_IN).timed, 0);
});

test('like objects that take clicks, show on a condition, change to other costumes or show other text are kept', () => {
  const clicked = work('w', [overlay('좋아요 꾹', [[hat('when_object_click'), block('start_scene', 's3', null)]])]);
  const dialog = work('w', [overlay('ask', [[hat(), { type: 'repeat_inf', params: [null], statements: [[
    { type: 'if_else', params: [block('boolean_basic_operator', block('get_variable', 'mode', null), 'EQUAL', text('M')), null], statements: [[block('show', null)], [block('hide', null)]] },
  ]] }]])]);
  set(dialog, 'ask', { objectType: 'textBox', entity: { text: '이 맵에 좋아요를 누르시겠습니까?' } });
  const title = work('w', [overlay('title', [[hat(), block('change_to_some_shape', block('get_pictures', 'p1'), null)]])]);
  set(title, 'title', { sprite: { pictures: [{ id: 'p1', name: '메인화면' }, { id: 'p2', name: '좋아요 눌러줘' }] } });
  const credit = work('w', [overlay('좋아요와 관심작품', [])]);
  set(credit, '좋아요와 관심작품', { objectType: 'textBox', entity: { text: 'made by someone' } });
  for (const entry of [clicked, dialog, title, credit]) assert.deepEqual(hideLikeOverlays(entry), []);

  const card = work('w', [overlay('card', [])]);
  set(card, 'card', { sprite: { pictures: [{ id: 'p1', name: '좋아요 눌러줘' }, { id: 'p2', name: '좋아요 꾹' }] } });
  assert.deepEqual(hideLikeOverlays(card), ['card']);
});

test('a run-button intro that casts a message to a like page animation moves straight on, its first scene skipped when that loses nothing', () => {
  const intro = (extra: Obj[] = [], handler: B[] = []) => {
    const entry = work('w', [
      overlay('thumb', [[hat('when_run_button_click'), block('message_cast', 'm1', null), block('hide', null)]]),
      overlay('page', [[hat('when_message_cast'), ...handler, block('change_to_some_shape', block('get_pictures', 'p1'), null), block('wait_second', text('4'), null),
        { type: 'repeat_basic', params: [text('100'), null], statements: [[block('move_y', text('1'), null)]] },
        block('stop_object', 'otherThread', null), onward()],
      [hat('when_message_cast'), { type: 'repeat_inf', params: [null], statements: [[block('change_scale_size', text('1'), null)]] }]]),
      overlay('좋&북 요청', [[hat('when_message_cast'), block('show', null), block('wait_second', text('2'), null), block('hide', null)]]),
      ...extra,
    ]);
    for (const object of (entry as { objects: Array<{ script: string }> }).objects) {
      object.script = object.script.replaceAll('"when_message_cast","params":[null]', '"when_message_cast","params":[null,"m1"]');
    }
    set(entry, '좋&북 요청', { entity: { visible: false } });
    (entry as { variables: unknown[] }).variables.push({ id: 'g', name: 'g', variableType: 'variable' });
    return entry;
  };
  const plain = intro();
  assert.deepEqual(skipLikePrompts(plain, BUILT_IN), { gates: 0, timed: 1, redirects: [[0, 1]] });
  assert.deepEqual(JSON.parse(objectOf(plain, 'thumb').script)[0].map((b: B) => b.type), ['when_run_button_click', 'start_neighbor_scene']);
  assert.deepEqual(hideLikeOverlays(intro()), ['좋&북 요청']);

  const setsUp = [overlay('setup', [[hat('when_run_button_click'), block('set_variable', 'g', text('1'), null)]]), overlay('hud', [[hat(), block('get_variable', 'g', null)]], 's2')];
  const kept = intro(setsUp);
  assert.deepEqual(skipLikePrompts(kept, BUILT_IN), { gates: 0, timed: 1, redirects: [] });

  const busy = intro([overlay('hud', [[hat(), block('get_variable', 'g', null)]], 's2')], [block('set_variable', 'g', text('1'), null)]);
  assert.deepEqual(skipLikePrompts(busy, BUILT_IN), { gates: 0, timed: 0, redirects: [] });
});

test('a like request nobody ever sees does not make a scene a like prompt', () => {
  const entry = work('w', [
    overlay('좋아요 눌러주신 분들', [], 's1'),
    overlay('fade', [[hat(), block('wait_second', text('1'), null), onward()]], 's1'),
  ]);
  set(entry, '좋아요 눌러주신 분들', { entity: { visible: false } });
  assert.deepEqual(skipLikePrompts(entry, BUILT_IN).redirects, []);
});
