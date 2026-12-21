/** Verifies the vanilla-compat mother script and that tessvm leaves the mother idle. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@tess/compiler';
import { BLOCK_PARAM_COUNTS } from '../packages/compiler/src/block-params.ts';
import { Vm, type EntryProjectLike } from '@tess/vm';
import {
  buildObject, buildScript, buildTable, buildTemplate, COMPAT_OBJECT_NAME, describe, hasWork, STATE_ID_PREFIX,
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
  assert.deepEqual(heads.filter((type) => type === 'when_run_button_click').length, 2);
  assert.deepEqual(heads.filter((type) => type === 'when_scene_start').length, 2);
  assert.ok(heads.includes('mouse_clicked') && heads.includes('mouse_click_cancled'));
});

test('only the names a work uses get scripts', () => {
  assert.equal(hasWork(NONE), false);
  assert.equal(hasWork({ ...NONE, mouseLock: 'id-vLock' }), false);
  const scroll = buildScript({ ...NONE, scrollY: 'id-vSy' }, { kind: 'table', tableId: 'tbl' }, counter());
  assert.deepEqual(scroll.map((stack) => stack[0]!.params[1]), ['38', '40']);
  assert.deepEqual(describe({ ...NONE, clipboard: 'id-vClip', scroll: 'm' }, (id) => `$${id}`), ['$id-vClip', '$SCROLL']);
});

test('compat table keeps every state cell non-empty', () => {
  const table = buildTable('tbl', 'row');
  assert.ok(table.fields.every((field) => field !== ''));
  assert.ok(table.data[0]!.value.slice(1).every((value) => value !== ''));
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
