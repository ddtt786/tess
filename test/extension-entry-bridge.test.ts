/**
 * Checks `packages/extension/src/page/entry-bridge.ts`: the `window.Entry` that
 * scripts written for entry's player read, write and wrap.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { Vm } from '@tess/vm';
import { toTessProject } from '../packages/extension/src/page/tess-project.ts';
import {
  bridgedCalls, mountEntryBridge, pairFunctions, type EntryBridgeOptions, type WorkShape,
} from '../packages/extension/src/page/entry-bridge.ts';

type Block = { id?: string; type: string; params: unknown[] };

const head = (label: string, slot: string): Block => ({
  id: `l${label}`, type: 'function_field_label',
  params: [label, { type: 'function_field_string', params: [{ type: slot, params: [] }, null] }],
});
const fn = (id: string, label: string, slot: string, body: Block[] = []) => ({
  id, type: 'normal', localVariables: [],
  content: JSON.stringify([[{ id: `d${id}`, type: 'function_create', params: [head(label, slot)] }, ...body]]),
});

function work() {
  return {
    id: 'w1', name: 'w', speed: 60, scenes: [{ id: 's1', name: 's' }],
    objects: [{
      id: 'o1', name: 'o', scene: 's1', objectType: 'sprite',
      script: JSON.stringify([[
        { id: 'h', type: 'when_run_button_click', params: [] },
        { id: 'c1', type: 'func_join', params: [{ type: 'text', params: ['owner_1'] }] },
        { id: 'c2', type: 'func_leave', params: [{ type: 'text', params: ['x'] }] },
      ]]),
      sprite: { pictures: [], sounds: [] }, entity: { x: 0, y: 0 },
    }],
    variables: [
      { id: 'v1', name: '$확장프로그램', variableType: 'variable', value: 0, object: null },
      { id: 'v2', name: '$점수', variableType: 'variable', value: 0, object: null },
      { id: 'l1', name: '$목록', variableType: 'list', array: [{ data: 'a' }], object: null },
    ],
    messages: [], tables: [],
    functions: [
      fn('plain', '그냥', 'stringParam_zz'),
      fn('leave', '$나가기', 'stringParam_aa'),
      fn('join', '$입장', 'stringParam_bb', [{ type: 'set_variable', params: ['v2', { type: 'stringParam_bb', params: [] }, null] }]),
    ],
  };
}

/** Loads a work into a vm and mounts `Entry` over it on the given page. */
function mount(source: ReturnType<typeof work>, page: object, more: Partial<EntryBridgeOptions> = {}) {
  const built = toTessProject(source as never).project;
  const shapes = { work: source as WorkShape, built: built as WorkShape };
  const vm = new Vm({ renderer: null, audio: null, reportCalls: bridgedCalls(pairFunctions(shapes.work, shapes.built)) });
  vm.load(built as never);
  (globalThis as { window?: unknown }).window = page;
  const options: EntryBridgeOptions = {
    ...shapes, projectId: 'w1', vm,
    run: () => vm.start(),
    stop: () => vm.stop(),
    pause: () => (vm.state === 'pause' ? vm.start() : vm.pause()),
    ...more,
  };
  return { vm, options, bridge: mountEntryBridge(options)! };
}

/** Reads a function's name the way the sharing script does, from its content's json. */
function nameIn(record: { content: unknown }): string {
  const names: string[] = [];
  const pattern = /"type"\s*:\s*"function_field_label"\s*,\s*"params"\s*:\s*\[\s*"([^"]+)"/g;
  for (const match of JSON.stringify(record.content).matchAll(pattern)) names.push(match[1]!);
  return names.join(' ').trim();
}

test('$ 함수 이름은 원래 작품에서 읽고, 빌드한 함수와는 순서로 짝짓는다', () => {
  const source = work();
  const built = toTessProject(source as never);
  const pairs = pairFunctions(source, built.project as never);
  assert.deepEqual([...pairs.values()].map((entry) => entry.id), ['plain', 'leave', 'join']);
  assert.equal(bridgedCalls(pairs).size, 2);
  // Counts that differ fall back to matching names without the `$`.
  const partial = pairFunctions(source, { functions: [{ id: 'b', content: fn('b', '입장', 'stringParam_c').content }] });
  assert.equal(partial.get('b')?.id, 'join');
});

test('대리 Entry 로 변수·리스트·엔진·함수 호출을 엔트리 모양 그대로 다룬다', () => {
  const page: { Entry?: any } = {};
  try {
    const { vm, bridge, options } = mount(work(), page);
    assert.ok(bridge);
    const Entry = page.Entry;
    assert.equal(Entry.projectId, 'w1');
    assert.equal(mountEntryBridge(options), null, '이미 있는 Entry 는 덮지 않습니다');

    // Hooks the `$` functions as the sharing script does.
    const seen: string[] = [];
    for (const [id, record] of Object.entries<any>(Entry.variableContainer.functions_)) {
      const name = nameIn(record);
      const schema = Entry.block[`func_${id}`];
      const key = Object.keys(record.paramMap).find((k) => k.startsWith('stringParam'))!;
      const original = schema.func;
      schema.func = function (this: { values: unknown[] }, ...args: unknown[]) {
        seen.push(`${name}:${String(this.values[record.paramMap[key]])}`);
        return original.apply(this, args);
      };
    }
    let toggled = 0;
    const toggleRun = Entry.engine.toggleRun;
    Entry.engine.toggleRun = function () {
      toggled += 1;
      return toggleRun.apply(this);
    };

    const find = (name: string) => Entry.variableContainer.variables_.find((v: any) => v.name_ === name);
    // A write while stopped carries into the run.
    find('$확장프로그램').setValue(1);
    assert.equal(Entry.engine.state, 'stop');
    Entry.engine.toggleRun();
    assert.equal(toggled, 1);
    assert.equal(Entry.engine.state, 'run');
    assert.equal(find('$확장프로그램').value_, 1);
    for (let frame = 0; frame < 3; frame += 1) vm.tick();
    assert.deepEqual(seen, ['$입장:owner_1', '$나가기:x']);
    assert.equal(find('$점수').value_, 'owner_1', '함수 본문은 그대로 돕니다');

    const list = Entry.variableContainer.lists_.find((l: any) => l.name_ === '$목록');
    assert.deepEqual(list.array_, [{ data: 'a' }]);
    list.array_ = [{ data: 1 }, { data: null }];
    assert.deepEqual(vm.variables.find((v) => v.name === '$목록')!.array, [{ data: 1 }, { data: '' }]);

    Entry.engine.toggleStop();
    assert.equal(Entry.engine.state, 'stop');
    bridge!.dispose();
    assert.equal(page.Entry, undefined);
    assert.equal(vm.onFunctionCall, null);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('보고할 함수가 없으면 컴파일 결과에 호출 보고가 들어가지 않는다', () => {
  const source = work();
  const built = toTessProject(source as never);
  const plain = new Vm({ renderer: null, audio: null });
  plain.load(built.project as never);
  const reported = new Vm({ renderer: null, audio: null, reportCalls: new Set([String((built.project.functions as any[])[2].id)]) });
  reported.load(built.project as never);
  const calls: unknown[][] = [];
  plain.onFunctionCall = (_id, args) => void calls.push(args);
  reported.onFunctionCall = (_id, args) => void calls.push(args);
  for (const vm of [plain, reported]) {
    vm.start();
    vm.tick();
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0]![0], 'owner_1');
});

test('tessvm 이 직접 하는 저장과 화질은 대리 Entry 에 나오지 않는다', () => {
  const source = work();
  source.variables.push(
    { id: 's1', name: '@기록', variableType: 'variable', value: 0, object: null },
    { id: 's2', name: '@목록', variableType: 'list', array: [], object: null },
  );
  source.functions.push(fn('save', '@저장', 'stringParam_sv'));
  const page: { Entry?: any } = {};
  try {
    mount(source, page);
    const { variables_, lists_, functions_ } = page.Entry.variableContainer;
    assert.deepEqual([...variables_, ...lists_].map((v: any) => v.name_), ['$확장프로그램', '$점수', '$목록']);
    assert.deepEqual(Object.keys(functions_).sort(), ['join', 'leave', 'plain']);
    assert.equal('stage' in page.Entry, false);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('저장 함수가 중간에 있어도 $ 함수의 호출은 제 함수로 전해진다', async () => {
  const source = work();
  source.functions.splice(1, 0, {
    id: 'save', type: 'normal', localVariables: [],
    content: JSON.stringify([[{ id: 'ds', type: 'function_create', params: [{ id: 'ls', type: 'function_field_label', params: ['@저장', null] }] }]]),
  });
  source.objects[0]!.script = JSON.stringify([[
    { id: 'h', type: 'when_run_button_click', params: [] },
    { id: 's', type: 'func_save', params: [] },
    { id: 'c', type: 'func_join', params: [{ type: 'text', params: ['room'] }] },
  ]]);
  const page: { Entry?: any } = {};
  try {
    const { vm } = mount(source, page);
    const seen: unknown[] = [];
    for (const id of ['join', 'leave']) {
      page.Entry.block[`func_${id}`].func = function (this: { values: unknown[] }) {
        seen.push([id, this.values[0]]);
      };
    }
    page.Entry.engine.toggleRun();
    // The save block waits on a promise, so the ticks leave room for it to settle.
    for (let i = 0; i < 3; i += 1) {
      vm.tick();
      await new Promise((done) => setTimeout(done, 0));
    }
    assert.deepEqual(seen, [['join', 'room']]);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('id 와 이름은 원래 작품의 것이고, 쓴 값은 vm 에 들어간다', () => {
  const page: { Entry?: any } = {};
  try {
    const { vm } = mount(work(), page);
    const Entry = page.Entry;
    assert.equal(Entry.variableContainer.getVariable('v2').name_, '$점수');
    assert.equal(Entry.variableContainer.getListByName('$목록').id_, 'l1');
    assert.equal(Entry.container.getObject('o1').name, 'o');

    // Items pushed straight into a stopped work's list are there when it runs.
    const list = Entry.variableContainer.getList('l1');
    list.array_.push({ data: 'b' });
    Entry.engine.toggleRun();
    const stored = vm.variables.find((v) => v.name === '$목록')!;
    assert.deepEqual(stored.array.map((item) => item.data), ['a', 'b']);
    list.appendValue('c');
    list.replaceValue(1, 'z');
    list.deleteValue(2);
    list.insertValue(1, 'y');
    assert.deepEqual(stored.array.map((item) => item.data), ['y', 'z', 'c']);
    Entry.container.getObject('o1').entity.setX(37);
    assert.equal(vm.targets[0]!.entity.x, 37);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('실행 이벤트가 엔트리 이름으로 나간다', () => {
  const page: { Entry?: any } = {};
  try {
    const { vm, bridge } = mount(work(), page);
    const Entry = page.Entry;
    const seen: string[] = [];
    for (const name of ['run', 'beforeStop', 'stop']) Entry.addEventListener(name, () => seen.push(`${name}:${vm.state}`));
    Entry.engine.toggleRun();
    Entry.engine.togglePause();
    assert.ok(Entry.engine.isState('pause'));
    Entry.engine.togglePause();
    Entry.engine.toggleStop();
    assert.deepEqual(seen, ['run:run', 'run:run', 'beforeStop:run', 'stop:stop']);
    // A work that stops itself is noticed on the player's next beat.
    Entry.engine.toggleRun();
    vm.stop();
    bridge.sync();
    assert.equal(seen.at(-1), 'stop:stop');
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('이름에 $ 가 없는 함수도 func 를 바꾸면 다음 실행부터 호출이 전해진다', () => {
  const source = work();
  source.objects[0]!.script = JSON.stringify([[
    { id: 'h', type: 'when_run_button_click', params: [] },
    { id: 'c', type: 'func_plain', params: [{ type: 'text', params: ['hi'] }] },
  ]]);
  const page: { Entry?: any } = {};
  try {
    const { vm } = mount(source, page);
    const seen: unknown[] = [];
    page.Entry.block.func_plain.func = function (this: { values: unknown[] }) {
      seen.push(this.values[0]);
    };
    page.Entry.engine.toggleRun();
    vm.tick();
    assert.deepEqual(seen, ['hi']);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('비워 둔 실행 프레임에도 같은 Entry 가 있고, 엔트리 실행기에 돌려준 프레임은 건드리지 않는다', async () => {
  const dom = new JSDOM('<iframe src="about:blank"></iframe>', { url: 'https://playentry.org/project/x' });
  try {
    await new Promise((done) => setTimeout(done, 0));
    const page = dom.window as unknown as Window & { Entry?: any };
    const frame = page.document.querySelector('iframe')!;
    const { bridge } = mount(work(), page, { frame });
    const inner = () => frame.contentWindow as unknown as { Entry?: any };
    assert.equal(inner().Entry, page.Entry);

    // A reloaded frame comes back without it and gets it on the next beat.
    delete inner().Entry;
    bridge.sync();
    assert.equal(inner().Entry, page.Entry);

    const real = { engine: { state: 'stop' } };
    frame.setAttribute('src', '/iframe/x');
    inner().Entry = real;
    bridge.sync();
    bridge.dispose();
    assert.equal(inner().Entry, real);
    assert.equal(page.Entry, undefined);
  } finally {
    delete (globalThis as { window?: unknown }).window;
    dom.window.close();
  }
});

test('다른 출처로 잡힌 빈 프레임은 한 번만 다시 비우고, 읽을 수 있게 되면 Entry 를 놓는다', () => {
  const page: { Entry?: unknown } = {};
  try {
    let opaque = true;
    const replaced: string[] = [];
    const inner: { Entry?: unknown } = {};
    const contentWindow = new Proxy(inner, {
      get(target, key) {
        if (key === 'location') return { replace: (url: string) => replaced.push(url) };
        if (opaque) throw new Error('Permission denied');
        return Reflect.get(target, key);
      },
    });
    const frame = { isConnected: true, getAttribute: () => 'about:blank', contentWindow } as unknown as HTMLIFrameElement;
    const { bridge } = mount(work(), page, { frame });
    bridge.sync();
    assert.deepEqual(replaced, ['about:blank']);
    assert.equal(inner.Entry, undefined);

    opaque = false;
    bridge.sync();
    assert.equal(inner.Entry, page.Entry);

    opaque = true;
    bridge.dispose();
    assert.equal(page.Entry, undefined);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});
