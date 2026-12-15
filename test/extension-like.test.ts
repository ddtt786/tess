/** Skipping like prompts: structural matches only, everything else left alone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { skipLikePrompts } from '../packages/extension/src/page/like-prompt.ts';

type B = Record<string, unknown>;
const num = (value: number | string): B => ({ type: 'number', params: [String(value)] });
const calc = (left: B, op: string, right: B): B => ({ type: 'calc_basic', params: [left, op, right] });
const self = (property: string): B => ({ type: 'coordinate_object', params: [null, 'self', null, property] });
const ease = (target: number, property: string, divisor: number) =>
  calc(calc(num(target), 'MINUS', self(property)), 'DIVIDE', num(divisor));
const getVar = (id: string): B => ({ type: 'get_variable', params: [id, null] });
const spring = (id: string, target: number, divisor: number, keep: number): B => ({
  type: 'set_variable',
  params: [id, calc(ease(target, 'size', divisor), 'PLUS', calc(getVar(id), 'MULTI', num(keep))), null],
});
const repeat = (count: number, ...body: B[]): B => ({ type: 'repeat_basic', params: [num(count), null], statements: [body] });
const block = (type: string, ...params: unknown[]): B => ({ type, params });
const hat = (type = 'when_scene_start', ...params: unknown[]): B => ({ type, params: params.length ? params : [null] });
const nickname = (): B => ({ type: 'get_nickname', params: [] });

interface Obj { id: string; scene: string; script: string }
function work(objects: Array<[string, string, B[][]]>, shared = true) {
  return {
    id: 'w', name: 'w', thumb: null,
    scenes: [{ id: 's1', name: '1' }, { id: 's2', name: '2' }, { id: 's3', name: '3' }],
    variables: [{ id: 'list', name: 'list', variableType: 'list', isCloud: shared }, { id: 'v', name: 'v', variableType: 'variable' }],
    messages: [{ id: 'm1', name: 'm1' }],
    functions: [], tables: [],
    objects: objects.map(([id, scene, threads]) => ({ id, scene, objectType: 'sprite', script: JSON.stringify(threads) })),
  } as never;
}
const scriptOf = (entry: unknown, id: string) =>
  JSON.parse(((entry as { objects: Obj[] }).objects.find((object) => object.id === id))!.script) as B[][];

// ---------------------------------------------------------------------------
const gate = (elseBody: B[] = [block('add_value_to_list', nickname(), 'list', null)]): B => ({
  type: 'if_else',
  params: [block('is_included_in_list', null, 'list', null, nickname(), null), null, null],
  statements: [[block('start_neighbor_scene', 'next', null)], elseBody],
});

test('a shared-list gate at scene start goes straight on', () => {
  const entry = work([['g', 's2', [[hat(), gate()]]]]);
  assert.deepEqual(skipLikePrompts(entry), { gates: 1, timed: 0, redirects: [[1, 2]] });
  assert.deepEqual(scriptOf(entry, 'g')[0]!.map((b) => b.type), ['when_scene_start', 'start_neighbor_scene']);
});

test('the same gate as an if with the add below it goes straight on, other exits or not', () => {
  const split = [
    hat(),
    { type: '_if', params: [block('is_included_in_list', null, 'list', null, nickname(), null), null], statements: [[block('start_neighbor_scene', 'next', null)]] },
    block('add_value_to_list', nickname(), 'list', null),
  ];
  const entry = work([['g', 's2', [split]], ['k', 's2', [[hat(), block('start_scene', 's3', null)]]]]);
  assert.deepEqual(skipLikePrompts(entry), { gates: 1, timed: 0, redirects: [[1, 2]] });
  assert.deepEqual(scriptOf(entry, 'g')[0]!.map((b) => b.type), ['when_scene_start', 'start_neighbor_scene']);
});

test('gates that are not the prompt are left alone', () => {
  const cases = [
    work([['g', 's2', [[hat(), gate()]]]], false),
    work([['g', 's2', [[hat(), gate([block('add_value_to_list', nickname(), 'list', null), block('start_scene', 's3', null)])]]]]),
    work([['g', 's2', [[hat(), block('func_a', null), gate()]]]]),
    work([['g', 's2', [[hat(), block('set_variable', 'v', num(1), null), gate()]]], ['o', 's3', [[hat(), getVar('v')]]]]),
    work([['g', 's2', [[hat(), notGate([block('add_value_to_list', nickname(), 'list', null)]), block('start_neighbor_scene', 'next', null)]]]]),
  ];
  for (const entry of cases) {
    const before = JSON.stringify(entry);
    assert.deepEqual(skipLikePrompts(entry), { gates: 0, timed: 0, redirects: [] });
    assert.equal(JSON.stringify(entry), before);
  }
});

const notIn = (who: B = nickname()): B => block('boolean_not', null, block('is_included_in_list', null, 'list', null, who, null), null);
const notGate = (body: B[]): B => ({ type: '_if', params: [notIn(), null], statements: [body] });
const goes = (entry: unknown, id: string, at = 0) => scriptOf(entry, id)[at]!.map((b) => b.type);

test('gate variants go straight on: quiet blocks first, the check negated, a user name, the run button', () => {
  const stop = block('stop_object', 'all', null);
  const add = block('add_value_to_list', nickname(), 'list', null);
  const onward = block('start_neighbor_scene', 'next', null);
  const cases: Array<[unknown, string]> = [
    [work([['g', 's2', [[hat(), block('wait_second', num(1), null), block('show', null), gate()]]]]), 's2'],
    [work([['g', 's2', [[hat(), { type: 'if_else', params: [notIn(), null, null], statements: [[add, block('dialog', null)], [onward]] }]]]]), 's2'],
    [work([['g', 's2', [[hat(), notGate([add, stop]), onward]]]]), 's2'],
    [work([['g', 's2', [[hat(), gate([block('add_value_to_list', block('get_user_name'), 'list', null)])].map((b, i) =>
      i === 1 ? { ...b, params: [block('is_included_in_list', null, 'list', null, block('get_user_name'), null), null, null] } : b)]]]), 's2'],
    [work([['g', 's1', [[hat('when_run_button_click'), gate()]]]]), 's1'],
  ];
  for (const [entry, scene] of cases) {
    const from = ['s1', 's2', 's3'].indexOf(scene);
    assert.deepEqual(skipLikePrompts(entry as never), { gates: 1, timed: 0, redirects: [[from, from + 1]] });
    assert.deepEqual(goes(entry, 'g'), [scene === 's1' ? 'when_run_button_click' : 'when_scene_start', 'start_neighbor_scene']);
  }
});

// ---------------------------------------------------------------------------
const popAndSettle = (keep = 0.65): B[] => [
  repeat(40, spring('v', 80, 10, keep), block('change_scale_size', getVar('v'), null)),
  block('change_to_some_shape', block('get_pictures', 'p1'), null),
  repeat(15, block('change_scale_size', ease(85, 'size', 10), null)),
  block('change_to_some_shape', block('get_pictures', 'p2'), null),
  block('sound_from_to', block('get_sounds', 'a'), { type: 'text', params: ['0.1'] }, block('get_sound_duration', null, 'a', null), null),
  repeat(100, spring('v', 80, 10, 0.95), block('move_y', ease(10, 'y', 20), null), block('change_scale_size', getVar('v'), null)),
];

test('an animated prompt that leaves through a message goes straight to where it leads', () => {
  const entry = work([
    ['like', 's2', [[hat(), block('wait_second', num(0.5), null), block('show', null), ...popAndSettle(), block('message_cast', 'm1', null)]]],
    ['curtain', 's2', [[hat('when_message_cast', null, 'm1'), block('wait_second', num(1), null), block('start_scene', 's3', null)]]],
  ]);
  assert.deepEqual(skipLikePrompts(entry), { gates: 0, timed: 1, redirects: [[1, 2]] });
  assert.deepEqual(scriptOf(entry, 'like')[0], [hat(), { type: 'start_scene', params: ['s3', null], statements: [] }]);
});

test('a hold-and-shrink prompt goes straight to its next scene', () => {
  const thread = [
    hat(), block('wait_second', num(1.5), null), block('show', null),
    block('sound_something_with_block', block('get_sounds', 'a'), null),
    repeat(100, spring('v', 100, 10, 0.8), block('rotate_relative', ease(0, 'rotation', 10), null), block('change_scale_size', getVar('v'), null)),
    block('wait_second', num(4), null),
    repeat(50, block('change_scale_size', ease(0, 'size', 5), null)),
    block('hide', null),
    block('start_scene', 's3', null),
  ];
  const entry = work([['like', 's2', [thread, [hat('when_some_key_pressed', '27', null), block('start_scene', 's1', null)]]]]);
  assert.deepEqual(skipLikePrompts(entry), { gates: 0, timed: 1, redirects: [[1, 2]] });
  assert.equal((scriptOf(entry, 'like')[0]!.at(-1)!.params as unknown[])[0], 's3');
});

test('animations that differ in shape, or never leave, are left alone', () => {
  const cases = [
    work([['like', 's2', [[hat(), ...popAndSettle(0.7), block('start_scene', 's3', null)]]]]),
    work([['like', 's2', [[hat(), ...popAndSettle()]]]]),
    work([['like', 's2', [[hat('when_run_button_click'), ...popAndSettle(), block('start_scene', 's3', null)]]]]),
  ];
  for (const entry of cases) {
    const before = JSON.stringify(entry);
    assert.deepEqual(skipLikePrompts(entry), { gates: 0, timed: 0, redirects: [] });
    assert.equal(JSON.stringify(entry), before);
  }
});

test('a like request kept up only for first-time viewers takes the returning viewers\' branch', () => {
  const entry = work([['cover', 's1', [[hat(), block('show', null), {
    type: 'if_else', params: [block('is_included_in_list', null, 'list', null, nickname(), null), null, null],
    statements: [[repeat(50, block('add_effect_amount', 'transparency', num(2), null))], [block('change_to_some_shape', block('get_pictures', 'p2'), null)]],
  }, block('add_value_to_list', nickname(), 'list', null)]]]]);
  Object.assign((entry as { objects: object[] }).objects[0]!, { sprite: { pictures: [{ id: 'p1', name: 'cover' }, { id: 'p2', name: '좋아요 눌러주세요' }] } });
  assert.deepEqual(skipLikePrompts(entry), { gates: 1, timed: 0, redirects: [] });
  assert.deepEqual(goes(entry, 'cover'), ['when_scene_start', 'show', 'repeat_basic', 'add_value_to_list']);
});

test('a gate on "seen before or on the list" that adds the viewer from a clone goes on when the scene asks for a like', () => {
  const seen = block('boolean_and_or', block('boolean_basic_operator', getVar('v'), 'EQUAL', num(1)), 'OR',
    block('is_included_in_list', null, 'list', null, nickname(), null));
  const entry = (asks: boolean) => {
    const made = work([['like', 's1', [
      [hat('when_run_button_click'), { type: '_if', params: [seen, null], statements: [[block('start_neighbor_scene', 'next', null)]] },
        block('create_clone', 'self', null), block('show', null), block('func_x', null)],
      [hat('when_clone_start'), block('set_variable', 'v', num(1), null), block('add_value_to_list', nickname(), 'list', null)],
    ]]]);
    if (asks) Object.assign((made as { objects: object[] }).objects[0]!, { sprite: { pictures: [{ id: 'p1', name: '좋아요를 눌러야 작품을 실행할 수 있습니다' }] } });
    return made;
  };
  const asking = entry(true);
  assert.deepEqual(skipLikePrompts(asking), { gates: 1, timed: 0, redirects: [[0, 1]] });
  assert.deepEqual(goes(asking, 'like'), ['when_run_button_click', 'start_neighbor_scene']);
  assert.deepEqual(skipLikePrompts(entry(false)), { gates: 0, timed: 0, redirects: [] });
});
