/**
 * Checks `packages/extension/src/page/entry-bridge.ts`: the narrow `window.Entry`
 * that page scripts sharing a work's `$` variables poll and wrap.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@tess/vm';
import { toTessProject } from '../packages/extension/src/page/tess-project.ts';
import {
  bridgedCalls, mountEntryBridge, pairFunctions, wantsEntryBridge,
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
  assert.ok(wantsEntryBridge(source));
  assert.ok(!wantsEntryBridge({ variables: [{ name: '점수' }], functions: [fn('x', '보통', 'stringParam_q')] }));
  const pairs = pairFunctions(source, built.project as never);
  assert.deepEqual([...pairs.values()].map((entry) => entry.id), ['plain', 'leave', 'join']);
  assert.equal(bridgedCalls(pairs).size, 2);
  // Counts that differ fall back to matching names without the `$`.
  const partial = pairFunctions(source, { functions: [{ id: 'b', content: fn('b', '입장', 'stringParam_c').content }] });
  assert.equal(partial.get('b')?.id, 'join');
});

test('대리 Entry 로 변수·리스트·엔진·함수 호출을 엔트리 모양 그대로 다룬다', () => {
  const source = work();
  const built = toTessProject(source as never);
  const pairs = pairFunctions(source, built.project as never);
  const vm = new Vm({ renderer: null, audio: null, reportCalls: bridgedCalls(pairs) });
  vm.load(built.project as never);
  const page: { Entry?: any } = {};
  (globalThis as { window?: unknown }).window = page;
  try {
    const bridge = mountEntryBridge('w1', vm, pairs, () => vm.start(), () => vm.stop());
    assert.ok(bridge);
    const Entry = page.Entry;
    assert.equal(Entry.projectId, 'w1');
    assert.equal(mountEntryBridge('w1', vm, pairs, () => {}, () => {}), null, '이미 있는 Entry 는 덮지 않습니다');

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
  plain.onFunctionCall = (_id, args) => calls.push(args);
  reported.onFunctionCall = (_id, args) => calls.push(args);
  for (const vm of [plain, reported]) {
    vm.start();
    vm.tick();
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0]![0], 'owner_1');
});
