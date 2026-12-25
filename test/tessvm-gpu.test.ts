/** Checks `$GPU` functions (`packages/tessvm/src/gpu`) and the `$SCREEN` picture, with a stand-in for the card. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@tess/vm';
import { openGpu, type GpuDevice, type GpuList } from '../packages/tessvm/src/gpu/device.ts';
import type { DirectDevice } from '../packages/tessvm/src/gpu/webgpu.ts';
import type { GpuPlan } from '../packages/tessvm/src/gpu/plan.ts';
import { rounds } from '../packages/tessvm/src/gpu/runner.ts';
import { functionLabel } from '../packages/tessvm/src/runtime/save.ts';
import { bridgedCalls, pairFunctions } from '../packages/extension/src/page/entry-bridge.ts';
import { toTessProject } from '../packages/extension/src/page/tess-project.ts';

type Block = { type: string; params: unknown[]; statements?: Block[][] };
const block = (type: string, params: unknown[] = [], ...statements: Block[][]): Block => ({ type, params, statements });
const num = (value: number) => block('number', [String(value)]);
const get = (id: string) => block('get_variable', [id]);
const calc = (a: Block, operator: string, b: Block) => block('calc_basic', [a, operator, b]);
const set = (id: string, value: Block) => block('set_variable', [id, value]);
const add = (id: string, by = 1) => set(id, calc(get(id), 'PLUS', num(by)));
const put = (list: string, at: Block, value: Block) => block('change_value_list_index', [list, at, value]);
const item = (list: string, at: Block) => block('value_of_index_from_list', [null, list, null, at]);
const next = block('wait_until_true', [block('boolean_not', [null, block('continue_repeat')])]);
const less = (a: Block, b: Block) => block('boolean_basic_operator', [a, 'LESS', b]);
const loop = (test: Block, ...body: Block[]) => block('repeat_while_true', [test, 'while'], [...body, next]);

const WIDTH = 16;
const HEIGHT = 8;

/** `out[i] = x * 2 + y` over a grid. */
const grid = () => [
  set('i', num(0)), set('y', num(0)),
  loop(less(get('y'), get('H')),
    set('x', num(0)),
    loop(less(get('x'), get('W')),
      add('i'),
      set('t', calc(calc(get('x'), 'MULTI', num(2)), 'PLUS', get('y'))),
      put('out', get('i'), get('t')),
      add('x')),
    add('y')),
];

function project(body: Block[], name = '$GPU 그리기', after: Block[] = []) {
  const variable = (id: string, value = 0) => ({ id, name: id, variableType: 'variable', value, object: null });
  const list = (id: string, length: number) => ({
    id, name: id, variableType: 'list', object: null, array: Array.from({ length }, (_, at) => ({ data: at })),
  });
  return {
    id: 'w', name: 'w', speed: 60, scenes: [{ id: 's', name: 's' }], messages: [], tables: [],
    variables: [
      ...['i', 'x', 'y', 't', '$ACCEL', '$GPU_STATE', '$GPU_LEFT', '$GPU_LISTS', '$GPU_SEND', '$SCREEN_W', '$SCREEN_H', '$SCREEN_FRAME'].map((id) => variable(id)),
      variable('W', WIDTH), variable('H', HEIGHT), list('out', WIDTH * HEIGHT), list('src', 200), list('$SCREEN', 4), list('$GPU_칸', WIDTH * HEIGHT),
    ],
    functions: [{
      id: 'draw', type: 'normal', localVariables: [],
      content: [[block('function_create', [block('function_field_label', [name])], body)]],
    }],
    objects: [{
      id: 'o', name: 'o', scene: 's', objectType: 'sprite', rotateMethod: 'free',
      sprite: { pictures: [], sounds: [] }, entity: { x: 0, y: 0, width: 1, height: 1 },
      script: [[block('when_run_button_click'), block('repeat_inf', [], [block('func_draw'), ...after])]],
    }],
  };
}

/** A card whose shader is ready on the second look and answers with `cell(turn)`. */
function card(cell: (turn: number) => number, sent: string[] = [], misses: (call: number) => boolean = () => false) {
  let calls = 0;
  let looks = 0;
  const held = new Map<object, { revision: number; cells: Float32Array }>();
  const upload = (list: GpuList) => {
    if (held.get(list.key)?.revision !== list.revision) {
      const cells = new Float32Array(list.length);
      list.fill(cells);
      held.set(list.key, { revision: list.revision, cells });
      sent.push(`보냄 ${(list.key as { name: string }).name}`);
    }
    return held.get(list.key)!;
  };
  const device: GpuDevice = {
    capacity: 1e6, maxWidth: 4096, refuses: () => null, dispose() {},
    program: () => ({
      state: () => ((looks += 1) > 1 ? 'ready' : 'pending'),
      run: (_, size, lists, keeps = []) => {
        if (misses(calls += 1)) return null;
        lists.forEach(upload);
        const answer = Float32Array.from({ length: size.total }, (_, turn) => cell(turn));
        const keep = keeps[0];
        if (!keep) return [answer];
        const list = upload(keep.list);
        list.cells.set(answer, keep.first);
        list.revision = keep.tag;
        return [null];
      },
      dispose() {},
    }),
    fetch(key, revision) {
      sent.push(`받음 ${(key as { name: string }).name}`);
      held.get(key)!.revision = revision;
      return held.get(key)!.cells;
    },
    picture: (key) => ({ cells: held.get(key)!.cells }) as never,
  };
  return () => device;
}

function start(
  source: object, gpu: (() => GpuDevice | null) | null, renderer: object | null = null,
  webgpu: (() => Promise<DirectDevice | null>) | null = null,
) {
  const vm = new Vm({ renderer: renderer as never, audio: null, gpu, webgpu });
  vm.load(source as never);
  vm.start();
  return vm;
}
const value = (vm: Vm, name: string) => vm.variables.find((variable) => variable.name === name)!;
const right = (turn: number) => (turn % WIDTH) * 2 + Math.floor(turn / WIDTH);

test('격자 반복은 CPU 와 견준 뒤 카드로 넘어가고, 끝난 뒤 변수도 같다', () => {
  let asked = 0;
  const vm = start(project(grid()), card((turn) => { asked += 1; return right(turn); }));
  const plain = start(project(grid()), null);
  for (let tick = 0; tick < 6; tick += 1) {
    vm.tick();
    plain.tick();
    assert.deepEqual(value(vm, 'out').values, value(plain, 'out').values);
    for (const name of ['i', 'x', 'y', 't']) assert.equal(value(vm, name).value, value(plain, name).value, name);
  }
  assert.ok(asked > 0);
  assert.equal(vm.gpu!.report()[0]!.stage, 'on');
  assert.ok(vm.gpu!.report()[0]!.runs >= 2);
  assert.equal(value(vm, '$GPU_STATE').value, 2);
  assert.equal(value(vm, '$GPU_LEFT').value, 0);
});

test('카드의 답이 CPU 와 크게 다르면 쓰지 않는다', () => {
  const vm = start(project(grid()), card(() => 9999));
  for (let tick = 0; tick < 6; tick += 1) vm.tick();
  assert.equal(vm.gpu!.report()[0]!.stage, 'off');
  assert.equal(value(vm, 'out').values![17], right(17));
  assert.equal(value(vm, '$GPU_STATE').value, 0);
});

test('카드가 한 번 답하지 못하면 그 호출만 CPU 가 하고 다시 카드로 돈다', () => {
  const vm = start(project(resident()), card(near, [], (call) => call === 1 || call === 4));
  const plain = start(project(resident()), null);
  for (let tick = 0; tick < 9; tick += 1) {
    vm.tick();
    plain.tick();
    for (const name of ['i', 'x', 'y']) assert.equal(value(vm, name).value, value(plain, name).value, name);
  }
  assert.equal(vm.gpu!.report()[0]!.stage, 'on');
  assert.ok(vm.gpu!.report()[0]!.runs >= 4);
});

test('카드가 계속 답하지 못하면 CPU 에 남는다', () => {
  const vm = start(project(grid()), card(right, [], () => true));
  for (let tick = 0; tick < 14; tick += 1) vm.tick();
  assert.equal(vm.gpu!.report()[0]!.stage, 'off');
  assert.equal(value(vm, 'out').values![17], right(17));
});

test('빠른 카드를 달라고 해서 열리지 않으면 그냥 연다', () => {
  const asked: string[] = [];
  const before = (globalThis as any).OffscreenCanvas;
  (globalThis as any).OffscreenCanvas = class {
    getContext(_: string, { powerPreference }: { powerPreference: string }) {
      asked.push(powerPreference);
      return powerPreference === 'default' ? { getExtension: () => null } : null;
    }
  };
  try {
    openGpu();
  } finally {
    (globalThis as any).OffscreenCanvas = before;
  }
  assert.deepEqual(asked, ['high-performance', 'default']);
});

test('카드가 없으면 CPU 가 같은 블록을 돌린다', () => {
  const vm = start(project(grid()), () => null);
  vm.tick();
  assert.equal(value(vm, 'out').values![WIDTH * HEIGHT - 1], right(WIDTH * HEIGHT - 1));
});

test('이름이 $GPU 로 시작하지 않으면 카드를 열지 않는다', () => {
  assert.equal(start(project(grid(), '그리기'), () => assert.fail()).gpu, null);
});

test('바퀴끼리 이어지거나 옮길 수 없는 반복은 까닭과 함께 CPU 에 남는다', () => {
  const over = (...body: Block[]) => [set('i', num(0)), loop(less(get('i'), num(100)), add('i'), ...body)];
  const cases: Array<[Block[], RegExp]> = [
    [over(set('t', calc(calc(get('t'), 'MULTI', num(2)), 'PLUS', num(1))), put('out', get('i'), get('t'))), /앞 바퀴에서 이어집니다/],
    [over(put('src', get('i'), item('src', calc(get('i'), 'PLUS', num(1))))), /읽으면서 씁니다/],
    [over(put('out', get('i'), get('i')), block('stop_repeat')), /이어 가기가 없음|중간에 끝내/],
    [over(put('out', get('i'), block('get_project_timer_value'))), /옮길 수 없습니다/],
    [over(set('t', num(1))), /결과를 담는 리스트가 없습니다/],
    [[block('repeat_basic', [num(100)], [add('i'), put('out', get('i'), num(1))])], /한 프레임을 쓰는 반복/],
  ];
  for (const [body, why] of cases) {
    const [report] = start(project(body), () => null).gpu!.report();
    assert.equal(report!.stage, 'off');
    assert.match(report!.why, why);
  }
});

test('반복 횟수를 블록이 도는 만큼 센다', () => {
  const count = (op: string, from: number, limit: number, step: number) => rounds({
    kind: 'while', op, start: [{ input: 0, sign: 1 }], limit: 1, step: [{ input: 2, sign: 1 }],
  }, [from, limit, step]);
  assert.equal(count('<', 0, 10, 3), 4);
  assert.equal(count('<=', 1, 24, 1), 24);
  assert.equal(count('<=', 0, 9, 3), 4);
  assert.equal(count('>', 10, 0, -4), 3);
  assert.equal(count('<', 5, 5, 1), 0);
  assert.ok(Number.isNaN(count('<', 0, 10, -1)));
  assert.equal(rounds({ kind: 'times', times: 0 }, [7.9]), 7);
});

test('$ACCEL 은 시작 전부터 1 이고 멈춰도 그대로다', () => {
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project([], '그리기') as never);
  assert.equal(value(vm, '$ACCEL').value, 1);
  vm.start();
  vm.tick();
  vm.stop();
  assert.equal(value(vm, '$ACCEL').value, 1);
});

test('$SCREEN_FRAME 에 쓰면 $SCREEN 을 화소로 보여 주고, 멈추면 치운다', () => {
  const shown: Array<{ first: number[]; width: number; height: number } | null> = [];
  const renderer = {
    addEntity() {}, removeEntity() {}, flush() {},
    showScreen: (pixels: Uint8ClampedArray | null, width: number, height: number) =>
      shown.push(pixels && { first: [...pixels.slice(0, 8)], width, height }),
  };
  const vm = start(project([
    put('$SCREEN', num(1), num(0x112233)), put('$SCREEN', num(2), num(255)),
    set('$SCREEN_W', num(2)), set('$SCREEN_H', num(2)), add('$SCREEN_FRAME'),
  ], '그리기'), null, renderer);
  vm.tick();
  assert.deepEqual(shown.at(-1), { first: [0x11, 0x22, 0x33, 255, 0, 0, 255, 255], width: 2, height: 2 });
  vm.stop();
  assert.equal(shown.at(-1), null);
});

test('사이트 작품을 다시 지어도 $GPU 이름이 남고, 호출 보고에서 빠진다', () => {
  const source = project(grid()) as any;
  for (const fn of source.functions) fn.content = JSON.stringify(fn.content);
  for (const object of source.objects) object.script = JSON.stringify(object.script);
  const built = toTessProject(source as never).project;
  assert.equal(functionLabel(built.functions![0]!.content), '$GPU 그리기');
  assert.equal(bridgedCalls(pairFunctions(source as never, built as never)).size, 0);
  const vm = start(built, () => null);
  assert.equal(vm.gpu!.report()[0]!.stage, 'idle');
});

/** Close enough to pass the comparison, and still told apart from the processor's answer. */
const near = (turn: number) => Math.fround(right(turn) + 0.005);
/** The grid written to a list that stays on the card. */
const resident = () => JSON.parse(JSON.stringify(grid()).replaceAll('"out"', '"$GPU_칸"')) as Block[];

test('오브젝트 안으로 들어가 앞에 지어지는 함수가 있어도 이름이 제 함수에 붙는다', () => {
  const source = project(grid()) as any;
  const define = (id: string, label: string, body: Block[]) => ({
    id, type: 'normal', localVariables: [], content: [[block('function_create', [block('function_field_label', [label])], body)]],
  });
  source.objects[0].sprite.sounds.push({ id: 'beep', name: 'beep', filename: 'beep', ext: '.mp3', duration: 1 });
  source.functions.push(define('twin', '$GPU 그리기', [set('t', num(1))]), define('mine', '내 것', [block('sound_something_with_block', [block('get_sounds', ['beep'])])]));
  source.objects[0].script[0][1].statements[0].push(block('func_mine'), block('func_twin'));
  const built = toTessProject({
    ...source,
    functions: source.functions.map((fn: any) => ({ ...fn, content: JSON.stringify(fn.content) })),
    objects: source.objects.map((object: any) => ({ ...object, script: JSON.stringify(object.script) })),
  } as never).project;
  assert.deepEqual(built.functions!.map((fn) => functionLabel(fn.content)), ['내_것', '$GPU 그리기', '$GPU 그리기']);
  assert.deepEqual([...pairFunctions(source as never, built as never).values()].map((fn: any) => fn.id), ['mine', 'draw', 'twin']);
});

test('$GPU 리스트는 카드에 남고, 리스트 연산이 볼 때만 받아 온다', () => {
  const sent: string[] = [];
  const vm = start(project(resident()), card(near, sent));
  for (let tick = 0; tick < 6; tick += 1) vm.tick();
  assert.equal(value(vm, '$GPU_LISTS').value, 1);
  assert.deepEqual(sent, ['보냄 $GPU_칸']);
  for (const name of ['i', 'x', 'y']) assert.equal(value(vm, name).value, name === 'i' ? WIDTH * HEIGHT : name === 'x' ? WIDTH : HEIGHT);
  assert.equal(value(vm, '$GPU_칸').array[17]!.data, near(17));
  assert.deepEqual(sent, ['보냄 $GPU_칸', '받음 $GPU_칸']);
});

test('$GPU_SEND 는 이쪽에서 고친 리스트만 다시 보낸다', () => {
  const sent: string[] = [];
  const vm = start(project(resident()), card(right, sent));
  for (let tick = 0; tick < 4; tick += 1) vm.tick();
  value(vm, '$GPU_SEND').setValue(1);
  vm.tick();
  assert.deepEqual(sent, ['보냄 $GPU_칸']);
  value(vm, '$GPU_칸').touch();
  value(vm, '$GPU_SEND').setValue(2);
  vm.tick();
  assert.deepEqual(sent, ['보냄 $GPU_칸', '보냄 $GPU_칸']);
});

test('멈췄다 다시 시작하면 카드에 둔 것은 버린다', () => {
  const vm = start(project(resident()), card(near));
  for (let tick = 0; tick < 4; tick += 1) vm.tick();
  assert.equal(value(vm, '$GPU_칸').array[17]!.data, near(17));
  vm.tick();
  vm.stop();
  vm.start();
  assert.equal(value(vm, '$GPU_칸').array[17]!.data, 17);
});

test('$GPU 함수 안의 다른 블록이 읽기 전에는 받아 온다', () => {
  const sent: string[] = [];
  const vm = start(project([...resident(), set('t', item('$GPU_칸', num(18)))]), card(near, sent));
  for (let tick = 0; tick < 5; tick += 1) vm.tick();
  assert.equal(value(vm, 't').value, near(17));
  assert.ok(sent.includes('받음 $GPU_칸'));
});

test('$SCREEN 은 다른 블록이 항목을 읽지 않을 때만 카드에서 바로 보여 준다', () => {
  const body = JSON.parse(JSON.stringify(grid()).replaceAll('"out"', '"$SCREEN"')) as Block[];
  const run = (after: Block[]) => {
    const source = project(body, '$GPU 그리기', [set('$SCREEN_W', num(WIDTH)), set('$SCREEN_H', num(HEIGHT)), ...after, add('$SCREEN_FRAME')]);
    const screen = source.variables.find((variable) => variable.name === '$SCREEN') as { array?: Array<{ data: number }> };
    screen.array = Array.from({ length: WIDTH * HEIGHT }, () => ({ data: 0 }));
    let shown: unknown = null;
    const vm = start(source, card(right), {
      addEntity() {}, removeEntity() {}, flush() {}, showScreen: (picture: unknown) => { shown = picture; },
    });
    for (let tick = 0; tick < 5; tick += 1) vm.tick();
    return shown instanceof Uint8ClampedArray;
  };
  assert.equal(run([]), false);
  assert.equal(run([set('t', item('$SCREEN', num(1)))]), true);
});

test('$GPU 함수가 있는 작품은 모든 함수를, 스크립트는 빼고 자바스크립트 산술로 계산한다', () => {
  const sum = calc(num(0.1), 'PLUS', num(0.2));
  const source = project([set('t', sum), block('func_only'), block('func_both')], '$GPU 계산', [set('i', sum), block('func_both')]);
  const define = (id: string, body: Block[]) => ({
    id, type: 'normal', localVariables: [], content: [[block('function_create', [block('function_field_label', [id])], body)]],
  });
  source.functions.push(define('only', [set('x', sum)]), define('both', [set('y', sum)]));
  const vm = start(source, null);
  vm.tick();
  for (const name of ['t', 'x', 'y']) assert.equal(value(vm, name).value, 0.1 + 0.2, name);
  assert.equal(value(vm, 'i').value, 0.3);
});

test('$ACCEL 변수가 있어도 자바스크립트 산술이고, 규약이 없는 작품은 10진 산술이다', () => {
  const source = project([set('t', calc(num(0.1), 'PLUS', num(0.2)))], '계산');
  const plain = { ...source, variables: source.variables.filter((variable) => variable.name !== '$ACCEL') };
  for (const [work, sum] of [[source, 0.1 + 0.2], [plain, 0.3]] as const) {
    const vm = start(work, null);
    vm.tick();
    assert.equal(value(vm, 't').value, sum);
  }
});

test('규약 작품의 초시계는 따라잡지 못한 시간도 센다', () => {
  const source = project([block('choose_project_timer_action', [null, 'START'])], '시작');
  const plain = { ...source, variables: source.variables.filter((variable) => variable.name !== '$ACCEL') };
  const seconds = [source, plain].map((work) => {
    const vm = start(work, null);
    for (const now of [1000, 2000, 3000]) vm.advance(now);
    return vm.timerValue();
  });
  assert.ok(Math.abs(seconds[0]! - 2) < 0.05, String(seconds[0]));
  assert.ok(seconds[1]! < 0.2, String(seconds[1]));
});

test('지수로 적은 수는 규약 작품에서 수로 더한다', () => {
  const small = block('text', ['1e-7']);
  const sum = [set('i', num(0)), loop(less(get('i'), num(100)), add('i'), put('out', get('i'), calc(get('i'), 'PLUS', small)))];
  const vm = start(project(sum), card((turn) => turn + 1));
  for (let tick = 0; tick < 4; tick += 1) vm.tick();
  assert.equal(vm.gpu!.report()[0]!.stage, 'on');
  assert.equal(start(project(sum), null).gpu, null);
  const plain = start(project(sum), null);
  plain.tick();
  assert.equal(value(plain, 'out').values![0], 1 + 1e-7);
});

test('바퀴 번호로 계산한 칸 번호도 차례대로 늘면 카드에 남는다', () => {
  const sent: string[] = [];
  const body = [
    set('y', num(0)),
    loop(less(get('y'), get('H')),
      set('x', num(0)),
      loop(less(get('x'), get('W')),
        set('t', calc(calc(get('x'), 'MULTI', num(2)), 'PLUS', get('y'))),
        add('x'),
        set('i', calc(calc(get('y'), 'MULTI', get('W')), 'PLUS', get('x'))),
        put('$GPU_칸', get('i'), get('t'))),
      add('y')),
  ];
  const vm = start(project(body), card(near, sent));
  for (let tick = 0; tick < 6; tick += 1) vm.tick();
  assert.equal(vm.gpu!.report()[0]!.stage, 'on');
  assert.deepEqual(sent, ['보냄 $GPU_칸']);
  assert.equal(value(vm, '$GPU_칸').array[17]!.data, near(17));
  assert.equal(value(vm, 'i').value, WIDTH * HEIGHT);
});

test('칸 번호가 조건에 따라 바뀌면 셰이더가 번호를 함께 답한다', () => {
  const body = [set('i', num(0)), loop(less(get('i'), num(100)),
    set('t', calc(get('i'), 'PLUS', num(1))),
    block('_if', [less(get('i'), num(50))], [set('t', calc(num(50), 'MINUS', get('i')))]),
    put('out', get('t'), get('i')), add('i'))];
  const vm = new Vm({ renderer: null, audio: null, gpu: () => null });
  vm.load(project(body) as never);
  assert.equal(firstLoop(vm)!.sites[0]!.linear, null);
});

/** The first planned loop of a loaded work. */
const firstLoop = (vm: Vm) => (vm as unknown as { compileInput: { gpu: GpuPlan } }).compileInput.gpu.loops[0];

/** Each round writes a short row, which only a shader that writes into lists can do. */
const rows = (list: string) => [
  set('y', num(0)),
  loop(less(get('y'), num(100)),
    set('x', num(0)),
    loop(less(get('x'), calc(get('y'), 'MULTI', num(0.02))),
      add('x'),
      put(list, calc(get('y'), 'PLUS', num(1)), calc(get('y'), 'PLUS', get('x')))),
    add('y')),
];

/** A WebGPU stand-in that sets every written cell with `cell`. */
function directCard(cell: (at: number, now: number) => number) {
  const held = new Map<object, { revision: number; cells: Float32Array }>();
  const device: DirectDevice = {
    capacity: 1e6, maxWidth: 4096, refuses: () => null, dispose() {}, picture: () => null,
    program: () => ({
      state: () => 'ready',
      run: (_, _ints, lists, tags) => {
        lists.forEach((list, at) => {
          if (held.get(list.key)?.revision !== list.revision) {
            const cells = new Float32Array(list.length);
            list.fill(cells);
            held.set(list.key, { revision: list.revision, cells });
          }
          const mine = held.get(list.key)!;
          if (tags[at]) {
            mine.cells = mine.cells.map((now, index) => cell(index, now));
            mine.revision = tags[at];
          }
        });
        return true;
      },
      dispose() {},
    }),
    fetch(key, revision) {
      held.get(key)!.revision = revision;
      return held.get(key)!.cells;
    },
  };
  return () => Promise.resolve(device);
}

test('WebGL2 로 못 옮기는 반복이 있으면 WebGPU 로 돌고, 결과를 리스트로 받는다', async () => {
  const plain = start(project(rows('out')), null);
  plain.tick();
  const answer = value(plain, 'out').values!.map(Number);
  const vm = start(project(rows('out')), () => assert.fail(), null, directCard((at) => answer[at]!));
  vm.tick();
  assert.equal(value(vm, '$GPU_STATE').value, 1);
  await new Promise((done) => setTimeout(done));
  for (let tick = 0; tick < 4; tick += 1) vm.tick();
  const [report] = vm.gpu!.report();
  assert.deepEqual([report!.stage, report!.card], ['on', 'WebGPU']);
  assert.ok(report!.runs >= 2);
  assert.deepEqual(value(vm, 'out').values, answer);
});

test('WebGPU 의 답도 CPU 와 다르면 쓰지 않는다', async () => {
  const vm = start(project(rows('out')), () => null, null, directCard((at) => at + 999));
  await new Promise((done) => setTimeout(done));
  for (let tick = 0; tick < 4; tick += 1) vm.tick();
  assert.equal(vm.gpu!.report()[0]!.stage, 'off');
  assert.notEqual(value(vm, 'out').values![50], 1049);
});

test('WebGPU 가 없으면 그 반복은 까닭과 함께 CPU 에 남는다', async () => {
  const vm = start(project(rows('out')), card(right), null, () => Promise.resolve(null));
  await new Promise((done) => setTimeout(done));
  for (let tick = 0; tick < 3; tick += 1) vm.tick();
  const [report] = vm.gpu!.report();
  assert.equal(report!.stage, 'off');
  assert.match(report!.why, /작은 반복에서 리스트에 씁니다|미리 알 수 없습니다/);
});

test('WebGL2 로 모두 되는 작품은 WebGPU 를 열지 않는다', () => {
  start(project(grid()), card(right), null, () => assert.fail());
});

test('한 바퀴 안에서만 쓰는 리스트는 바퀴마다 따로 둔다', () => {
  const body = grid();
  const text = JSON.stringify(body).replace(JSON.stringify(put('out', get('i'), get('t'))),
    `${JSON.stringify(put('src', num(3), get('t')))},${JSON.stringify(put('out', get('i'), item('src', num(3))))}`);
  const vm = start(project(JSON.parse(text)), card(right));
  for (let tick = 0; tick < 4; tick += 1) vm.tick();
  assert.equal(vm.gpu!.report()[0]!.stage, 'on');
  assert.equal(value(vm, 'src').values![2], right(WIDTH * HEIGHT - 1));
});
