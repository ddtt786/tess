/** Verifies the vanilla-compat mother script and that tessvm leaves the mother idle. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@tess/compiler';
import { BLOCK_PARAM_COUNTS } from '../packages/compiler/src/block-params.ts';
import { Vm, type EntryProjectLike } from '@tess/vm';
import {
  buildObject, buildScript, buildTable, buildTemplate, COMPAT_OBJECT_NAME, COMPAT_PREFIX, COMPAT_VERSION,
  compatNeedsRefresh, describe, hasWork, motherVersionOf, outdatedMothersOf, SHORT_COPY_MAX, STATE_ID_PREFIX, upgradeCompat,
  type CompatBindings, type EntryBlock,
} from '../packages/extension/src/page/compat.ts';
import { TESSVM_VARIABLE_IDS } from '@tess/core';

const ALL: CompatBindings = {
  tessvm: 'id-vTess', clipboard: 'id-vClip', mouseLock: 'id-vLock', mouseButtons: ['id-vBtn', 'id-vBtn2'],
  deltaX: 'id-vDx', deltaY: 'id-vDy', scrollX: 'id-vSx', scrollY: 'id-vSy', scroll: 'id-mScroll', hideAnswer: true,
};
const NONE: CompatBindings = {
  tessvm: null, clipboard: null, mouseLock: null, mouseButtons: [],
  deltaX: null, deltaY: null, scrollX: null, scrollY: null, scroll: null, hideAnswer: true,
};

function walk(stacks: EntryBlock[][], visit: (block: EntryBlock) => void): void {
  const inner = (block: EntryBlock) => {
    visit(block);
    for (const param of block.params) {
      if (param && typeof param === 'object' && 'type' in param) inner(param as EntryBlock);
    }
    for (const stack of block.statements) stack.forEach(inner);
  };
  stacks.forEach((stack) => stack.forEach(inner));
}

function counter() {
  let n = 0;
  return () => `b${++n}`;
}

test('mother script uses known block shapes and binds only the given ids', () => {
  const script = buildScript(ALL, { kind: 'table', tableId: 'id-tbl' }, counter());
  const ids = new Set<string>();
  const referenced = new Set<string>();
  const known = new Set(['id-tbl', ...Object.values(ALL).flat().filter((v): v is string => typeof v === 'string')]);
  walk(script, (block) => {
    assert.ok(!ids.has(block.id), `duplicate block id ${block.id}`);
    ids.add(block.id);
    const expected = BLOCK_PARAM_COUNTS[block.type];
    if (expected !== undefined) assert.equal(block.params.length, expected, block.type);
    for (const param of block.params) if (typeof param === 'string' && param.startsWith('id-')) referenced.add(param);
  });
  for (const id of referenced) assert.ok(known.has(id), `unknown reference ${id}`);
  for (const id of ['id-vClip', 'id-vLock', 'id-vBtn', 'id-vBtn2', 'id-vDx', 'id-vDy', 'id-vSx', 'id-vSy', 'id-mScroll', 'id-tbl', 'id-vTess']) {
    assert.ok(referenced.has(id), `missing reference ${id}`);
  }
  const heads = script.map((stack) => stack[0]!.type);
  assert.deepEqual(heads.filter((type) => type === 'when_run_button_click').length, 6);
  assert.deepEqual(heads.filter((type) => type === 'when_scene_start').length, 6);
  assert.ok(heads.includes('mouse_clicked') && heads.includes('mouse_click_cancled'));
});

function assertModifierKeyCombo(expr: EntryBlock, key: string): void {
  assert.equal(expr.type, 'boolean_and_or');
  assert.equal(expr.params[1], 'AND');
  const left = expr.params[0] as EntryBlock;
  const right = expr.params[2] as EntryBlock;
  assert.equal(left.type, 'boolean_and_or');
  assert.equal(left.params[1], 'OR');
  assert.deepEqual(
    [left.params[0], left.params[2]].map((k) => ((k as EntryBlock).type === 'is_press_some_key' ? (k as EntryBlock).params[0] : null)),
    ['17', '18'],
  );
  assert.equal(right.type, 'is_press_some_key');
  assert.equal(right.params[0], key);
}

test('only the names a work uses get scripts', () => {
  assert.equal(hasWork(NONE), false);
  assert.equal(hasWork({ ...NONE, mouseLock: 'id-vLock' }), false);
  const scroll = buildScript({ ...NONE, scrollY: 'id-vSy' }, { kind: 'table', tableId: 'tbl' }, counter());
  assert.deepEqual(
    scroll.map((stack) => stack[0]!.type),
    ['when_run_button_click', 'when_scene_start', 'when_run_button_click', 'when_scene_start'],
  );
  const keys = scroll
    .filter((stack) => stack[0]!.type === 'when_run_button_click')
    .map((stack) => ((stack[1]!.statements[0]![0]!.params[0] as EntryBlock).params[2] as EntryBlock).params[0]);
  assert.deepEqual(keys, ['38', '40']);
  assert.deepEqual(describe({ ...NONE, clipboard: 'id-vClip', scroll: 'm' }, (id) => `$${id}`), ['$id-vClip', '$SCROLL']);
});

test('scroll stacks poll Ctrl/Alt+arrow and reset the axis variable to 0 after release', () => {
  const scroll = buildScript(
    { ...NONE, scrollX: 'id-vSx', scrollY: 'id-vSy', scroll: 'id-mScroll' },
    { kind: 'table', tableId: 'tbl' },
    counter(),
  );
  const expected: Array<[string, string, string, string]> = [
    ['38', '40', 'id-vSy', '1'],
    ['40', '38', 'id-vSy', '-1'],
    ['37', '39', 'id-vSx', '-1'],
    ['39', '37', 'id-vSx', '1'],
  ];
  const starts = scroll.filter((stack) => stack[0]!.type === 'when_run_button_click');
  assert.equal(scroll.length, expected.length * 2);
  assert.equal(starts.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    const [key, opposite, target, value] = expected[i]!;
    const body = starts[i]![1]!.statements[0]!;
    assert.equal(starts[i]![1]!.type, 'repeat_inf');
    assert.equal(body[0]!.type, 'wait_until_true');
    assertModifierKeyCombo(body[0]!.params[0] as EntryBlock, key);
    const setTarget = body.find((b) => b.type === 'set_variable' && b.params[0] === target);
    assert.equal((setTarget?.params[1] as EntryBlock).params[0], value);
    const releaseIdx = body.findIndex((b, idx) => idx > 0 && b.type === 'wait_until_true');
    assert.ok(releaseIdx > 0);
    assert.equal(body[releaseIdx - 1]!.type, 'wait_second');
    const released = body[releaseIdx]!.params[0] as EntryBlock;
    assert.equal(released.type, 'boolean_not');
    assertModifierKeyCombo(released.params[1] as EntryBlock, key);
    const resetIf = body[releaseIdx + 1]!;
    assert.equal(resetIf.type, '_if');
    const oppReleased = resetIf.params[0] as EntryBlock;
    assert.equal(oppReleased.type, 'boolean_not');
    assertModifierKeyCombo(oppReleased.params[1] as EntryBlock, opposite);
    const resetSet = resetIf.statements[0]![0]!;
    assert.equal(resetSet.type, 'set_variable');
    assert.equal(resetSet.params[0], target);
    assert.equal((resetSet.params[1] as EntryBlock).params[0], '0');
  }

  const msgOnly = buildScript({ ...NONE, scroll: 'id-mScroll' }, { kind: 'table', tableId: 'tbl' }, counter());
  for (const stack of msgOnly) {
    const body = stack[1]!.statements[0]!;
    assert.ok(!body.some((b) => b.type === '_if'));
  }
});

test('compat table keeps every cell non-empty and opens a chart by copy length', () => {
  const table = buildTable('tbl', 'row');
  assert.ok(table.fields.every((field) => field !== ''));
  assert.ok(table.fields.slice(0, 2).every((field) => field.trim() === ''));
  assert.notEqual(table.fields[0], table.fields[1]);
  assert.equal(table.data.length, 1);
  assert.equal(table.data[0]!.value.length, table.fields.length);
  assert.ok(table.data[0]!.value.every((value) => value !== ''));
  assert.deepEqual(table.chart.map((chart) => chart.type), ['pie', 'bar', 'bar']);
  assert.deepEqual(table.chart[1]!.categoryIndexes, []);
  assert.deepEqual(table.chart[2]!.categoryIndexes, []);
  assert.deepEqual(table.chart.slice(1).map((chart) => chart.xIndex), [table.fields.length - 2, table.fields.length - 1]);
  assert.equal(new Set(table.fields).size, table.fields.length);

  const script = buildScript(ALL, { kind: 'table', tableId: 'tbl' }, counter());
  const cells = new Set<string>();
  const charts: string[] = [];
  let limit: unknown = null;
  walk(script, (block) => {
    if (block.type === 'get_value_from_table' || block.type === 'set_value_from_table') {
      cells.add(String((block.params[1] as EntryBlock).params[0]) + ':' + String((block.params[2] as EntryBlock).params[0]));
    }
    if (block.type === 'open_table_chart') charts.push(String(block.params[1]));
    if (block.type === 'boolean_basic_operator' && (block.params[0] as EntryBlock)?.type === 'length_of_string') {
      limit = (block.params[2] as EntryBlock).params[0];
    }
  });
  // Row 1 is written only in the two long-copy columns; state stays in row 2.
  assert.deepEqual([...cells].filter((cell) => cell.startsWith('1:')).sort(), [`1:${table.fields.length - 1}`, `1:${table.fields.length}`]);
  assert.ok([...cells].every((cell) => cell.startsWith('1:') || cell.startsWith('2:')));
  // Numbers: Entry's chart dropdown matches by value and resets a string index to chart 0.
  assert.deepEqual(charts.sort(), ['0', '0', '1', '1', '2', '2']);
  walk(script, (block) => { if (block.type === 'open_table_chart') assert.equal(typeof block.params[1], 'number'); });
  assert.equal(limit, String(SHORT_COPY_MAX));
});

test('tessvm does not run the mother object', () => {
  const compiled = compileProject(`var score = 0
scene "s":
  object "o":
    when start do
      wait 1
    end
  end
end`, { path: 'compat.tess' });
  assert.deepEqual(compiled.errors, []);
  const project = compiled.project! as unknown as EntryProjectLike & { objects: Array<Record<string, unknown>>; variables: Array<{ id: string; name: string }> };
  const score = project.variables.find((variable) => variable.name === 'score')!;
  const block = (id: string, type: string, params: unknown[]) => ({
    id, x: 0, y: 0, type, params, statements: [], movable: null, deletable: 1, emphasized: false,
    readOnly: null, copyable: true, assemble: true, extensions: [],
  }) as EntryBlock;
  const setsScore = (name: string) => ({
    ...buildObject('mother', [[
      block('m1', 'when_run_button_click', [null]),
      block('m2', 'set_variable', [score.id, block('m3', 'number', ['5']), null]),
    ]]),
    name,
    text: name,
    entity: { ...buildObject('mother', []).entity, text: name },
    scene: project.objects[0]!.scene,
  });
  const run = (name: string) => {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load({ ...project, objects: [...project.objects, setsScore(name)] } as EntryProjectLike);
    vm.start();
    vm.tick();
    vm.tick();
    return Number(vm.variables.find((variable) => variable.name === 'score')!.getValue());
  };
  assert.equal(run(COMPAT_OBJECT_NAME), 0);
  assert.equal(run('tessvm 호환 v1'), 0);
  assert.equal(run('ordinary'), 5);
});

test('template binds fixed ids only, with no locals or tables', () => {
  const eo = buildTemplate();
  const mother = eo.objects[0]!;
  assert.equal(eo.tables.length, 0);
  assert.equal(mother.text, COMPAT_OBJECT_NAME);
  // Uploaded objects get new ids before locals are remapped, so the template has none.
  assert.ok(eo.variables.every((variable) => variable.object === null));
  for (const variable of eo.variables) {
    assert.ok(variable.id === TESSVM_VARIABLE_IDS[variable.name] || variable.id.startsWith(STATE_ID_PREFIX), variable.name);
    assert.ok(variable.name.length <= 10, variable.name);
  }
  const script = JSON.parse(mother.script) as EntryBlock[][];
  const types = new Set<string>();
  const used = new Set<string>();
  walk(script, (block) => {
    types.add(block.type);
    for (const param of block.params) if (typeof param === 'string' && param.startsWith('tessvm-')) used.add(param);
  });
  assert.ok(!types.has('get_value_from_table') && !types.has('open_table_chart'));
  for (const id of used) assert.ok(eo.variables.some((v) => v.id === id) || eo.messages.some((m) => m.id === id), id);
  for (const variable of eo.variables) {
    if (variable.id.startsWith(STATE_ID_PREFIX)) assert.ok(used.has(variable.id), `unused ${variable.name}`);
  }
});

test('compiler gives tessvm names their fixed ids', () => {
  const compiled = compileProject(`var CLIPBOARD as "$CLIPBOARD" = ""
var score = 0
scene "s":
  object "o":
    when signal "$SCROLL" do
      score += 1
    end
  end
end`, { path: 'ids.tess' });
  assert.deepEqual(compiled.errors, []);
  const project = compiled.project! as unknown as { variables: Array<{ id: string; name: string }>; messages: Array<{ id: string; name: string }> };
  assert.equal(project.variables.find((v) => v.name === '$CLIPBOARD')!.id, 'tessvm-CLIPBOARD');
  assert.notEqual(project.variables.find((v) => v.name === 'score')!.id.slice(0, 7), 'tessvm-');
  assert.equal(project.messages.find((m) => m.name === '$SCROLL')!.id, 'tessvm-SCROLL');
});

test('motherVersionOf and outdatedMothersOf detect older and unversioned mothers', () => {
  const v1 = { id: 'm1', name: 'tessvm 호환 v1', objectType: 'textBox', text: 'tessvm 호환 v1' };
  const v1Dup = { id: 'm2', name: 'tessvm 호환 v1 (1)', objectType: 'textBox', text: 'tessvm 호환 v1' };
  const eoV1 = { id: 'm3', name: '글상자', objectType: 'textBox', entity: { getText: () => 'tessvm 호환 v1' } };
  const unversioned = { id: 'm4', name: 'tessvm 호환', objectType: 'textBox', text: 'tessvm 호환' };
  const current = { id: 'm5', name: COMPAT_OBJECT_NAME, objectType: 'textBox', text: COMPAT_OBJECT_NAME };
  const newer = { id: 'm6', name: `tessvm 호환 v${COMPAT_VERSION + 1}`, objectType: 'textBox', text: `tessvm 호환 v${COMPAT_VERSION + 1}` };
  const ordinary = { id: 'o1', name: 'ordinary', objectType: 'sprite', text: '' };

  assert.equal(motherVersionOf(v1), 1);
  assert.equal(motherVersionOf(v1Dup), 1);
  assert.equal(motherVersionOf(eoV1), 1);
  assert.equal(motherVersionOf(unversioned), null);
  assert.equal(motherVersionOf(current), COMPAT_VERSION);
  assert.equal(motherVersionOf(newer), COMPAT_VERSION + 1);

  const fakeEntry = {
    container: { objects_: [v1, v1Dup, eoV1, unversioned, current, newer, ordinary] },
    engine: { isState: () => false },
  };
  assert.deepEqual(outdatedMothersOf(fakeEntry).map((o) => o.id), ['m1', 'm2', 'm3', 'm4']);
  assert.equal(upgradeCompat({
    container: { objects_: [current, newer, ordinary] },
    engine: { isState: () => false },
  }), null);
  assert.equal(upgradeCompat({
    ...fakeEntry,
    engine: { isState: (state: string) => state === 'run' },
  }), null);
});

test('compatNeedsRefresh detects newly added bindings, scenes, and missing table', () => {
  assert.equal(COMPAT_PREFIX, 'tessapi');
  const makeVar = (id: string, name: string) => ({ id_: id, name_: name, object_: null });
  const makeEntry = (
    vars: Array<{ id_: string; name_: string; object_: null }>,
    messages: Array<{ id: string; name: string }>,
    mothers: Array<{ id: string; scene: string; script: unknown }>,
    scenes: string[],
    tables: Array<{ name: string }>,
  ) => ({
    variableContainer: { variables_: vars, messages_: messages },
    container: {
      objects_: mothers.map((m) => ({
        id: m.id,
        name: COMPAT_OBJECT_NAME,
        objectType: 'textBox',
        text: COMPAT_OBJECT_NAME,
        scene: m.scene,
        script: m.script,
      })),
    },
    scene: { getScenes: () => scenes },
    playground: { dataTable: { tables } },
  });

  const baseVars = [makeVar('id-clip', '$CLIPBOARD')];
  const baseScript = buildScript(
    { ...NONE, clipboard: 'id-clip' },
    { kind: 'table', tableId: 'tbl' },
    counter(),
  );
  const tbl = { name: COMPAT_PREFIX };

  assert.equal(compatNeedsRefresh(makeEntry(baseVars, [], [{ id: 'm1', scene: 's1', script: JSON.stringify(baseScript) }], ['s1'], [tbl])), false);
  // Missing copy table for $CLIPBOARD.
  assert.equal(compatNeedsRefresh(makeEntry(baseVars, [], [{ id: 'm1', scene: 's1', script: JSON.stringify(baseScript) }], ['s1'], [])), true);
  // Legacy table name is still accepted.
  assert.equal(compatNeedsRefresh(makeEntry(baseVars, [], [{ id: 'm1', scene: 's1', script: JSON.stringify(baseScript) }], ['s1'], [{ name: 'tessvm 호환' }])), false);
  // Newly added scene without a mother.
  assert.equal(compatNeedsRefresh(makeEntry(baseVars, [], [{ id: 'm1', scene: 's1', script: JSON.stringify(baseScript) }], ['s1', 's2'], [tbl])), true);
  // Newly added $SCROLL_Y variable.
  assert.equal(compatNeedsRefresh(makeEntry([...baseVars, makeVar('id-sy', '$SCROLL_Y')], [], [{ id: 'm1', scene: 's1', script: JSON.stringify(baseScript) }], ['s1'], [tbl])), true);
  // Newly added $SCROLL signal.
  assert.equal(compatNeedsRefresh(makeEntry(baseVars, [{ id: 'id-scroll', name: '$SCROLL' }], [{ id: 'm1', scene: 's1', script: JSON.stringify(baseScript) }], ['s1'], [tbl])), true);
  // $DELTA_X without $M_LOCK is inactive and should not trigger refresh.
  assert.equal(compatNeedsRefresh(makeEntry([...baseVars, makeVar('id-dx', '$DELTA_X')], [], [{ id: 'm1', scene: 's1', script: JSON.stringify(baseScript) }], ['s1'], [tbl])), false);
  // Live Entry.Code script shape via getBlockList(false).
  const liveBlocks: EntryBlock[] = [];
  walk(baseScript, (b) => liveBlocks.push(b));
  const liveScript = { getBlockList: () => liveBlocks };
  assert.equal(compatNeedsRefresh(makeEntry(baseVars, [], [{ id: 'm1', scene: 's1', script: liveScript }], ['s1'], [tbl])), false);
  assert.equal(compatNeedsRefresh(makeEntry([...baseVars, makeVar('id-btn', '$M_BUTTONS')], [], [{ id: 'm1', scene: 's1', script: liveScript }], ['s1'], [tbl])), true);
});
