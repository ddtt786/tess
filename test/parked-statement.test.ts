/** `do(...)` statements in value slots, statement bundles and `num(<판단>)`. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { UNPARKABLE_BLOCKS as CORE_UNPARKABLE } from '../packages/core/index.ts';
import { compileProject } from '../packages/compiler/src/index.ts';
import { decompileProject } from '../packages/decompiler/src/index.ts';
import { Vm } from '../packages/tessvm/src/runtime/engine.ts';
import { UNPARKABLE_BLOCKS } from '../packages/tessvm/src/compile/codegen.ts';

const wrap = (body: string, extra = '') => `${extra}
scene "s":
  object "o":
    when start do
${body.split('\n').map((line) => `      ${line}`).join('\n')}
    end
  end
end`;

/** Script blocks as nested `[type, ...params, statements?]`, ids dropped. */
function shape(block: any): any {
  if (Array.isArray(block)) return block.map(shape);
  if (!block || typeof block !== 'object' || !block.type) return block;
  const params = (block.params ?? []).map(shape);
  return block.statements?.length ? [block.type, ...params, block.statements.map(shape)] : [block.type, ...params];
}

function scriptOf(source: string): any[] {
  const result = compileProject(source);
  assert.deepEqual(result.errors, []);
  return shape(JSON.parse((result.project as any).objects[0].script))[0].slice(1);
}

function runVm(source: string): Vm {
  const result = compileProject(source, { path: 'test.tess' });
  assert.ok(result.project, result.errors[0]?.message ?? '컴파일 실패');
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(result.project as unknown as never);
  vm.start();
  return vm;
}

const variable = (vm: Vm, name: string) => vm.variables.find((item) => item.name === name)!;
const valueOf = (vm: Vm, name: string) => Number(variable(vm, name).getValue());
const entityOf = (vm: Vm) => (vm as any).targets[0].entity;

const decompiled = (source: string) => {
  const result = compileProject(source);
  assert.deepEqual(result.errors, []);
  return decompileProject(result.project as any, [], { inline: true });
};

/** A one-object work whose start script is the given blocks. */
function rawProject(blocks: unknown[], extra: Record<string, unknown> = {}) {
  return {
    name: 'w',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [
      { id: 'v1', name: 'a', variableType: 'variable', value: '0', object: null },
      { id: 'l1', name: 'q', variableType: 'list', array: [{ data: '1' }], object: null },
    ],
    messages: [],
    functions: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: null,
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [], sounds: [] },
      script: JSON.stringify([[{ type: 'when_run_button_click', params: [null], statements: [] }, ...blocks]]),
    }],
    ...extra,
  };
}

const num = (value: string) => ({ type: 'number', params: [value] });
const field = (inner: unknown, next: unknown = null) => ({ type: 'function_field_string', params: [inner, next] });
const setA = (value: string) => ({ type: 'set_variable', params: ['v1', num(value), null], statements: [] });

// ---------------------------------------------------------------------------
//  Compiling
// ---------------------------------------------------------------------------
test('판단 자리의 do(...) 는 function_field_boolean 이 된다', () => {
  const [loop] = scriptOf(wrap('while do(i += 1) or i < 10:\n  forward 10\nend', 'var i = 0'));
  assert.equal(loop[0], 'repeat_while_true');
  const [or] = loop.slice(1);
  assert.equal(or[0], 'boolean_and_or');
  assert.deepEqual(or[1].slice(0, 1), ['function_field_boolean']);
  assert.equal(or[1][1][0], 'change_variable');
  assert.equal(or[1][2], null);
});

test('값 자리의 do(...) 는 function_field_string 이 되고 칸 순서를 지킨다', () => {
  const source = wrap('f(q[1] + do(remove q[1]) * 0)', 'list q = [1]\nfunction f(v):\n  say v\nend');
  const [call] = scriptOf(source);
  const sum = call[1];
  assert.equal(sum[0], 'calc_basic');
  assert.equal(sum[1][0], 'value_of_index_from_list');
  assert.deepEqual(sum[3].slice(0, 1), ['calc_basic']);
  assert.equal(sum[3][1][0], 'function_field_string');
  assert.equal(sum[3][1][1][0], 'remove_value_from_list');
});

test('문장 자리의 do(...) 는 빈 만일 블록 하나에 체인으로 묶인다', () => {
  const [bundle] = scriptOf(wrap('do(go -61 45, a = 0, a = 3)', 'var a = 1'));
  assert.equal(bundle[0], '_if');
  assert.deepEqual(bundle[3], [[]]);
  const types: string[] = [];
  for (let node = bundle[1]; node; node = node[2]) {
    assert.equal(node[0], 'function_field_boolean');
    types.push(node[1][0]);
  }
  assert.deepEqual(types, ['locate_xy', 'set_variable', 'set_variable']);
});

test('num(<판단>) 은 판단 + 0 이다', () => {
  const [move] = scriptOf(wrap('x += num(key_down("right")) * 5'));
  assert.deepEqual(move[1].slice(0, 1), ['calc_basic']);
  assert.deepEqual(move[1][1], ['calc_basic', ['is_press_some_key', '39', null], 'PLUS', ['number', '0']]);
});

test('num() 에 판단이 아닌 값을 넣으면 오류다', () => {
  const result = compileProject(wrap('x += num(3)'));
  assert.ok(result.errors.some((error) => error.message.includes('num()')), JSON.stringify(result.errors));
});

test('do(...) 안의 기다리는 문장·흐름 문장은 오류다', () => {
  for (const inner of ['wait 1', 'say "a" for 1', 'if a > 0:\n  a = 1\nend', 'stop']) {
    const result = compileProject(wrap(`a = do(${inner})`, 'var a = 0'));
    assert.ok(result.errors.some((error) => error.message.includes('do(...)')), inner);
  }
});

test('wait do(...) 는 판단으로 읽힌다', () => {
  const [wait] = scriptOf(wrap('wait do(x += 1)'));
  assert.equal(wait[0], 'wait_until_true');
  assert.equal(wait[1][0], 'function_field_boolean');
});

test('tessvm 과 core 의 UNPARKABLE_BLOCKS 가 같다', () => {
  assert.deepEqual([...UNPARKABLE_BLOCKS].sort(), [...CORE_UNPARKABLE].sort());
});

// ---------------------------------------------------------------------------
//  Running
// ---------------------------------------------------------------------------
test('C 식 반복: 조건 칸의 문장이 바퀴마다 먼저 돈다', () => {
  const vm = runVm(wrap('while do(i += 1) or i < 10:\n  n += 1\nend\ndone = 1', 'var i = 0\nvar n = 0\nvar done = 0'));
  for (let tick = 0; tick < 30 && valueOf(vm, 'done') !== 1; tick += 1) vm.tick(16);
  assert.equal(valueOf(vm, 'i'), 10);
  assert.equal(valueOf(vm, 'n'), 9);
});

test('BFS: 값을 읽은 다음 같은 칸에서 첫 항목을 지운다', () => {
  const source = wrap(
    'while length(q) > 0:\n  visit(q[1] + do(remove q[1]) * 0)\nend\ndone = 1',
    'var done = 0\nlist q = [1, 2]\nlist seen = []\nfunction visit(v):\n  in seen add v\n  if v < 4:\n    in q add v + 2\n  end\nend',
  );
  const vm = runVm(source);
  for (let tick = 0; tick < 30 && valueOf(vm, 'done') !== 1; tick += 1) vm.tick(16);
  assert.deepEqual(variable(vm, 'seen').array.map((item) => Number(item.data)), [1, 2, 3, 4, 5]);
  assert.equal(variable(vm, 'q').array.length, 0);
});

test('한 줄 애니메이션: 기다리는 동안 매 프레임 한 번씩 다가간다', () => {
  const vm = runVm(wrap('wait do(x += (a - x) / 2) or abs(a - x) < 1\ndone = 1', 'var a = 64\nvar done = 0'));
  const xs: number[] = [];
  for (let tick = 0; tick < 4; tick += 1) {
    vm.tick(16);
    xs.push(entityOf(vm).x);
  }
  assert.deepEqual(xs.slice(0, 3), [32, 48, 56]);
  for (let tick = 0; tick < 20 && valueOf(vm, 'done') !== 1; tick += 1) vm.tick(16);
  assert.ok(Math.abs(entityOf(vm).x - 64) < 1);
});

test('묶은 문장은 적은 순서대로 한 프레임에 돈다', () => {
  const vm = runVm(wrap('do(go -61 45, a = 0, a = a + 3)', 'var a = 1'));
  vm.tick(16);
  assert.equal(valueOf(vm, 'a'), 3);
  assert.equal(entityOf(vm).x, -61);
  assert.equal(entityOf(vm).y, 45);
});

test('num(키) 로 if 없이 움직인다', () => {
  const vm = runVm(wrap('forever:\n  x += num(key_down("right")) * 5 - num(key_down("left")) * 5\nend'));
  vm.tick(16);
  assert.equal(entityOf(vm).x, 0);
  vm.pressedKeys.add(39);
  vm.tick(16);
  vm.tick(16);
  assert.equal(entityOf(vm).x, 10);
});

test('값 칸의 do(...) 는 undefined 로 읽힌다: 숫자 0, 판단 거짓', () => {
  const vm = runVm(wrap('a = do(b = 2) * 1\nif do(b += 1):\n  a = 99\nend', 'var a = 5\nvar b = 0'));
  vm.tick(16);
  assert.equal(valueOf(vm, 'a'), 0);
  assert.equal(valueOf(vm, 'b'), 3);
});

// ---------------------------------------------------------------------------
//  Decompiling
// ---------------------------------------------------------------------------
test('되돌리면 do(...) 와 num(...) 으로 읽힌다', () => {
  const source = wrap(
    [
      'x += num(key_down("right")) * 5',
      'while do(i += 1) or i < 10:',
      '  forward 10',
      'end',
      'wait do(x += (i - x) / 3) or abs(i - x) < 0.1',
      'do(go -61 45, i = 0)',
    ].join('\n'),
    'var i = 0',
  );
  const back = decompiled(source).source;
  assert.match(back, /x \+= \(num\(key_down\("right"\)\) \* 5\)/);
  assert.match(back, /while \(do\(i \+= 1\) or \(i < 10\)\):/);
  assert.match(back, /wait \(do\(x \+= \(\(i - x\) \/ 3\)\) or/);
  assert.match(back, /^\s+do\(go -61 45, i = 0\)$/m);
  assert.doesNotMatch(back, /\[decompile/);
  const again = compileProject(back);
  assert.deepEqual(again.errors, []);
});

test('여러 칸에 하나씩 끼운 하드웨어 블록은 do(...) 하나로 읽힌다', () => {
  const carrier = {
    type: 'some_hardware_matrix',
    params: [field(setA('1')), field(setA('2')), num('0'), num('0'), field({ type: 'locate_x', params: [num('7'), null], statements: [] })],
    statements: [],
  };
  const result = decompileProject(rawProject([carrier]) as any, [], { inline: true });
  assert.match(result.source, /^\s+do\(a = 1, a = 2, x = 7\)$/m);
  assert.deepEqual([...result.warnings], []);
});

test('판단 칸의 값 블록은 값 그대로 읽힌다', () => {
  const loop = {
    type: 'repeat_while_true',
    params: [{ type: 'length_of_list', params: [null, 'l1', null] }, 'while', null],
    statements: [[{ type: 'remove_value_from_list', params: [num('1'), 'l1', null], statements: [] }]],
  };
  const result = decompileProject(rawProject([loop]) as any, [], { inline: true });
  assert.match(result.source, /while length\(q\):/);
});

test('판단과 값이 서로의 칸에 꽂힌 블록은 Tess 를 거쳐도 같은 블록으로 돌아온다', () => {
  const key = { type: 'is_press_some_key', params: ['32', null] };
  const getA = { type: 'get_variable', params: ['v1'] };
  const say = { type: 'dialog', params: [num('1'), 'speak'], statements: [] };
  const blocks = [
    { type: 'set_variable', params: ['v1', key, null], statements: [] },
    { type: '_if', params: [getA], statements: [[say]] },
    { type: 'set_variable', params: ['v1', { type: 'get_boolean_value', params: [key] }, null], statements: [] },
    { type: 'set_variable', params: ['v1', { type: 'get_boolean_value', params: [getA] }, null], statements: [] },
    { type: '_if', params: [num('0')], statements: [[say]] },
  ];
  const result = decompileProject(rawProject(blocks) as any, [], { inline: true });
  assert.match(result.source, /a = key_down\("space"\)$/m);
  assert.match(result.source, /if a:/);
  assert.match(result.source, /a = str\(key_down\("space"\)\)$/m);
  assert.match(result.source, /a = str\(a\)$/m);
  assert.match(result.source, /if bool\(0\):/);
  const again = compileProject(result.source);
  assert.deepEqual(again.errors, []);
  const thread = JSON.parse(again.project!.objects[0].script)[0];
  const shape = (block: any): unknown => (block && typeof block === 'object' && block.type
    ? [block.type, ...(block.params ?? []).filter((param: unknown) => param && typeof param === 'object').map(shape)]
    : null);
  assert.deepEqual(thread.slice(1).map(shape), [
    ['set_variable', ['is_press_some_key']],
    ['_if', ['get_variable']],
    ['set_variable', ['get_boolean_value', ['is_press_some_key']]],
    ['set_variable', ['get_boolean_value', ['get_variable']]],
    ['_if', ['number']],
  ]);
});

test('판단 + 0 은 num(...) 으로, 판단 + 숫자는 num(...) + 숫자로 읽힌다', () => {
  const key = { type: 'is_press_some_key', params: ['38', null] };
  const blocks = [
    { type: 'set_variable', params: ['v1', { type: 'calc_basic', params: [key, 'PLUS', num('0')] }, null], statements: [] },
    { type: 'set_variable', params: ['v1', { type: 'calc_basic', params: [num('2'), 'PLUS', key] }, null], statements: [] },
  ];
  const result = decompileProject(rawProject(blocks) as any, [], { inline: true });
  assert.match(result.source, /a = num\(key_down\("up"\)\)$/m);
  assert.match(result.source, /a = \(num\(key_down\("up"\)\) \+ 2\)$/m);
});

test('체인으로 이어진 문장과 값 블록: 값은 버리고 문장만 남는다', () => {
  const chain = field(setA('4'), field({ type: 'calc_basic', params: [num('1'), 'PLUS', num('2')] }, field(setA('5'))));
  const block = { type: 'locate_x', params: [chain, null], statements: [] };
  const result = decompileProject(rawProject([block]) as any, [], { inline: true });
  assert.match(result.source, /x = do\(a = 4, a = 5\)/);
});
