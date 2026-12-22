/**
 * Checks the default behaviour of use, useobject and usetext when decompiling .ent to Tess.
 *
 * One fragment file (objects/<name>.tess) is written per object, and main.tess keeps only
 * useobject/usetext references.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decompileProject, restoreTableRows } from '@tess/decompiler';
import { compileProject } from '@tess/compiler';
import type { RawEntity } from '@tess/decompiler';

/** Contents of a decompiled fragment file; assets are held as bytes. */
const utf8 = (data: Uint8Array) => new TextDecoder('utf-8').decode(data);


/**
 * Builds project.json data with a minimal script and one sprite.
 *
 * @param sceneCount number of scenes to create
 * @returns base project entity data
 */
function minimalProject(sceneCount = 1): RawEntity {
  const startHat = () => ({ type: 'when_run_button_click', params: [null], statements: [] });
  const waitOneSecond = () => ({
    type: 'wait_second',
    params: [{ type: 'number', params: ['1'] }, null],
    statements: [],
  });

  const scenes = sceneCount === 1
    ? [{ id: 'scene1', name: '장면 1' }]
    : [{ id: 'scene1', name: '장면 1' }, { id: 'scene2', name: '장면 2' }];

  return {
    name: '되돌리기 테스트',
    speed: 60,
    scenes,
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [
      {
        id: 'obj1',
        name: '주인공',
        objectType: 'sprite',
        scene: 'scene1',
        rotateMethod: 'free',
        script: JSON.stringify([[startHat(), waitOneSecond()]]),
        entity: { x: 10, y: 0, scaleX: 1, scaleY: 1, visible: true },
        sprite: { pictures: [], sounds: [] },
        selectedPictureId: null,
      },
      {
        id: 'obj2',
        name: '점수판',
        objectType: 'textBox',
        scene: sceneCount === 1 ? 'scene1' : 'scene2',
        rotateMethod: 'free',
        script: JSON.stringify([[startHat(), waitOneSecond()]]),
        entity: {
          x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true,
          colour: '#ff0000', bgColor: '#ffffff', font: '20px Nanum Gothic', fontSize: 20,
        },
        text: '점수: 0',
        sprite: { pictures: [], sounds: [] },
      },
    ],
  };
}

test('되돌리기는 기본적으로 오브젝트마다 objects/이름.tess 조각 파일을 만든다', () => {
  const project = minimalProject(1);
  const result = decompileProject(project, []);

  // main.tess holds a single useobject/usetext line, not an inline object/text declaration.
  assert.match(result.source, /useobject "objects\/주인공\.tess"/);
  assert.match(result.source, /usetext "objects\/점수판\.tess"/);
  assert.doesNotMatch(result.source, /object "주인공"/);
  assert.doesNotMatch(result.source, /text "점수판"/);

  const fragmentPaths = result.assets.map((a) => a.path).sort();
  assert.deepEqual(fragmentPaths, ['objects/점수판.tess', 'objects/주인공.tess']);

  // The fragment file holds content not wrapped in object/text (starting at indent 0).
  const heroFragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.doesNotMatch(heroFragment, /^object /m);
  assert.match(heroFragment, /^when start do$/m);
  assert.match(heroFragment, /^ {2}wait 1$/m); // when bodies are indented one level
});

test('장면이 여러 개면 objects/장면이름/이름.tess 로 장면마다 폴더를 나눈다', () => {
  const project = minimalProject(2);
  const result = decompileProject(project, []);

  assert.match(result.source, /useobject "objects\/장면_1\/주인공\.tess"/);
  assert.match(result.source, /usetext "objects\/장면_2\/점수판\.tess"/);

  const fragmentPaths = result.assets.map((a) => a.path).sort();
  assert.deepEqual(fragmentPaths, ['objects/장면_1/주인공.tess', 'objects/장면_2/점수판.tess']);
});

test('되돌린 결과(main.tess + 조각 파일)는 다시 정상적으로 컴파일된다', () => {
  const project = minimalProject(1);
  const result = decompileProject(project, []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-'));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }

  const recompiled = compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));
  assert.equal(recompiled.project!.objects.length, 2);
  assert.deepEqual(
    recompiled.project!.objects.map((o) => o.objectType).sort(),
    ['sprite', 'textBox'],
  );
});

/**
 * Restores hard-coded costume/sound ids.
 *
 * When the source refers to a costume or sound by its literal id string, decompiling converts it to a
 * name reference so the recompiled project still points at the right resource.
 */
function trickProject() {
  const startHat = () => ({ type: 'when_run_button_click', params: [null], statements: [] });
  const literal = (value: any) => ({ type: 'text', params: [value] });

  return {
    name: '트릭 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'pic1',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: {
        pictures: [
          { id: 'pic1', name: '기본', fileurl: null, dimension: { width: 10, height: 10 } },
          { id: '0cdd', name: '점프', fileurl: null, dimension: { width: 10, height: 10 } },
        ],
        sounds: [
          { id: 'snd1', name: '점프음', fileurl: null, ext: '.mp3', duration: 1 },
          { id: 'xk9q', name: '효과음', fileurl: null, ext: '.mp3', duration: 1 },
        ],
      },
      script: JSON.stringify([[
        startHat(),
        // A literal string holding the real Entry id, not a get_pictures/get_sounds list pick.
        { type: 'sound_something_with_block', params: [literal('xk9q'), null], statements: [] },
        { type: 'change_to_some_shape', params: [literal('0cdd'), null], statements: [] },
        // A literal number means "switch to the n-th costume", not an id reference.
        { type: 'change_to_some_shape', params: [{ type: 'number', params: ['2'] }, null], statements: [] },
      ]]),
    }],
  };
}

/**
 * Entry looks up parameter blocks in the running function's `paramMap`, so another function's
 * parameter block finds no value there. Restored as a name, it would be unknown to that function and
 * the statement would be dropped.
 */
test('슬라이드 변수는 범위째로 되돌아오고 다시 컴파일해도 슬라이드다', () => {
  const project = minimalProject() as unknown as Record<string, unknown>;
  project.variables = [
    { id: 'v1', name: 'depth', variableType: 'slide', value: 2, minValue: 0, maxValue: 4, visible: false },
    { id: 'v2', name: 'plain', variableType: 'variable', value: 7, visible: false },
  ];
  const result = decompileProject(project as unknown as RawEntity, [], { inline: true });
  assert.match(result.source, /^var depth = 2 from 0 to 4$/m);
  assert.match(result.source, /^var plain = 7$/m);

  const compiled = compileProject(result.source, { path: 'main.tess' });
  assert.equal(compiled.errors.length, 0, compiled.errors[0]?.message);
  const depth = compiled.project!.variables.find((item) => item.name === 'depth')!;
  assert.equal(depth.variableType, 'slide');
  assert.equal(depth.minValue, 0);
  assert.equal(depth.maxValue, 4);
});

test('다른 함수의 매개변수를 가리키는 블록은 이름이 아니라 빈 값으로 되돌린다', () => {
  const project = minimalProject() as unknown as Record<string, unknown>;
  const header = (label: string, param: string) => ({
    type: 'function_field_label',
    params: [label, { type: 'function_field_string', params: [{ type: param, params: [] }] }],
  });
  project.functions = [
    {
      id: 'aaaa',
      content: JSON.stringify([[
        { type: 'function_create_value', params: [header('mine', 'stringParam_own'), null, null,
          // The body reaches for `stringParam_other`, which belongs to `yours`.
          { type: 'stringParam_other', params: [] }], statements: [[]] },
      ]]),
    },
    {
      id: 'bbbb',
      content: JSON.stringify([[
        { type: 'function_create_value', params: [header('yours', 'stringParam_other'), null, null,
          { type: 'stringParam_other', params: [] }], statements: [[]] },
      ]]),
    },
  ];
  const result = decompileProject(project as unknown as RawEntity, []);
  const mine = result.source.slice(result.source.indexOf('function mine('));
  assert.match(mine.slice(0, mine.indexOf('end')), /return 0/, '다른 함수의 매개변수는 빈 값이 된다');
  const yours = result.source.slice(result.source.indexOf('function yours('));
  assert.match(yours.slice(0, yours.indexOf('end')), /return a/, '자기 매개변수는 이름 그대로다');
  const compiled = compileProject(result.source, { path: 'main.tess' });
  assert.equal(
    compiled.errors.filter((error) => /선언되지 않은 이름/.test(error.message)).length,
    0,
    '되돌린 소스에 그 함수에 없는 이름이 남지 않는다',
  );
});

test('모양/소리 값에 진짜 엔트리 id 를 그대로 박아 넣은 트릭은 이름으로 되돌린다', () => {
  const result = decompileProject(trickProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^ {2}play sound "효과음"$/m);
  assert.match(fragment, /^ {2}costume = "점프"$/m);
  // "Switch to the n-th costume" does not clash with literal ids, so it stays a number.
  assert.match(fragment, /^ {2}costume = 2$/m);
  assert.doesNotMatch(fragment, /xk9q/);
  assert.doesNotMatch(fragment, /0cdd/);
});

test('되돌린 트릭 코드도 다시 정상적으로 컴파일된다', () => {
  const result = decompileProject(trickProject(), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-trick-'));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }

  const recompiled = compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));
});

/**
 * Restores the type of n-th resource indices.
 *
 * Index values used for resource references come in several forms in Entry; decompiling turns them
 * all into numbers.
 */
const NUMBER_VALUES = [
  ['number 블록', (value: any) => ({ type: 'number', params: [value] })],
  ['text 블록', (value: any) => ({ type: 'text', params: [value] })],
  ['text 블록 · 숫자', (value: any) => ({ type: 'text', params: [Number(value)] })],
  ['number 블록 · 숫자', (value: any) => ({ type: 'number', params: [Number(value)] })],
  ['맨 문자열', (value: any) => value],
  ['맨 숫자', (value: any) => Number(value)],
];

function nthResourceProject(numberValue: any) {
  const startHat = () => ({ type: 'when_run_button_click', params: [null], statements: [] });

  return {
    name: '순번 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'pic1',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: {
        pictures: [
          { id: 'pic1', name: '기본', fileurl: null, dimension: { width: 10, height: 10 } },
          { id: 'pic2', name: '점프', fileurl: null, dimension: { width: 10, height: 10 } },
        ],
        sounds: [{ id: 'snd1', name: '점프음', fileurl: null, ext: '.mp3', duration: 1 }],
      },
      script: JSON.stringify([[
        startHat(),
        { type: 'change_to_some_shape', params: [numberValue('1'), null], statements: [] },
        { type: 'sound_something_with_block', params: [numberValue('1'), null], statements: [] },
      ]]),
    }],
  };
}

for (const [label, numberValue] of NUMBER_VALUES) {
  test(`모양·소리 순번(${label})은 문자열이 아니라 숫자로 되돌아온다`, () => {
    const result = decompileProject(nthResourceProject(numberValue), []);
    const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

    assert.match(fragment, /^ {2}costume = 1$/m);
    assert.match(fragment, /^ {2}play sound 1$/m);
    assert.doesNotMatch(fragment, /costume = "1"/);
    assert.doesNotMatch(fragment, /play sound "1"/);
  });

  test(`순번(${label})으로 되돌린 코드도 다시 정상적으로 컴파일된다`, () => {
    const result = decompileProject(nthResourceProject(numberValue), []);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-nth-'));
    const mainFile = path.join(dir, 'main.tess');
    fs.writeFileSync(mainFile, result.source);
    for (const asset of result.assets) {
      const target = path.join(dir, asset.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, asset.data);
    }

    const recompiled = compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
    assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

    const thread = JSON.parse(recompiled.project!.objects[0].script)[0];
    const shape = thread.find((b: any) => b.type === 'change_to_some_shape');
    assert.equal(shape.params[0].type, 'number');
    assert.deepEqual(shape.params[0].params, ['1']);
  });
}

// Numbers whose text changes when rewritten stay strings so name lookups still match.
test('"01" 처럼 다시 적으면 달라지는 값은 숫자로 바꾸지 않는다', () => {
  const result = decompileProject(nthResourceProject(() => ({ type: 'text', params: ['01'] })), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^ {2}costume = "01"$/m);
});

/** Decompiles picture_index and picture_name of coordinate_object without placeholders. */
test('coordinate_object 의 모양 번호·모양 이름도 자리표시자 없이 되돌아온다', () => {
  const source = `
scene "s":
  object "다른":
    default costume 기본 "a.png" size 1 1
  end
  object "o":
    default costume 기본 "a.png" size 1 1
    when start do
      var 이름 = costume("다른")
      var 번호 = costume_number("다른")
      var 내이름 = costume
      var 내번호 = costume_number
    end
  end
end`;
  const compiled = compileProject(source, { path: 'x.tess' });
  assert.deepEqual(compiled.errors, []);

  const decompiled = decompileProject(compiled.project!, []);
  assert.deepEqual(decompiled.warnings, []);

  const fragment = utf8(decompiled.assets.find((a) => a.path === 'objects/o.tess')!.data);
  assert.doesNotMatch(fragment, /\[decompile/);
  assert.match(fragment, /^ {2}이름 = costume\("다른"\)$/m);
  assert.match(fragment, /^ {2}번호 = costume_number\("다른"\)$/m);
  assert.match(fragment, /^ {2}내이름 = costume$/m);
  assert.match(fragment, /^ {2}내번호 = costume_number$/m);
});

/**
 * Restores hard-coded resource ids inside functions.
 *
 * A function that changes only one object's resources becomes a local function of that object.
 * A function touching several objects' resources stays global and uses the force id syntax.
 */
// Two forms put an id in the costume slot: a typed string (text block) and a get_pictures dropdown
// block. Both are handled the same inside functions.
const SHAPE_VALUES = [
  ['손으로 박아 넣은 id', (value: any) => ({ type: 'text', params: [value] })],
  ['드롭다운으로 고른 모양', (value: any) => ({ type: 'get_pictures', params: [value] })],
];

/** With `shared: true` the function also changes the second object's costume. */
function hardcodedFunctionProject(shapeValue: any, { shared = false } = {}) {
  const startHat = () => ({ type: 'when_run_button_click', params: [null], statements: [] });
  const sprite = (id: string, name: string, pictures: any) => ({
    id,
    name,
    objectType: 'sprite',
    scene: 'scene1',
    rotateMethod: 'free',
    selectedPictureId: pictures[0].id,
    entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true, regX: 5, regY: 5 },
    sprite: { pictures, sounds: [] },
    script: JSON.stringify([[startHat(), { type: 'func_fn1', params: [null], statements: [] }]]),
  });
  const picture = (id: string, name: string) => ({ id, name, fileurl: null, dimension: { width: 10, height: 10 } });

  const body = [{ type: 'change_to_some_shape', params: [shapeValue('qio1'), null], statements: [] }];
  if (shared) body.push({ type: 'change_to_some_shape', params: [shapeValue('zzz1'), null], statements: [] });

  return {
    name: '하드코딩 함수 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    aiUtilizeBlocks: [],
    objects: [
      sprite('obj1', '주인공', [picture('pic1', '기본'), picture('qio1', '점프')]),
      sprite('obj2', '조연', [picture('pic2', '기본'), picture('zzz1', '구르기')]),
    ],
    functions: [{
      id: 'fn1',
      content: JSON.stringify([[{
        type: 'function_create',
        params: [{ type: 'function_field_label', params: ['점프하기', null] }],
        // Points at the real Entry id of the "점프" costume, not its name.
        statements: [body],
      }]]),
    }],
  };
}

/** Extracts the decompiled result to a temp dir and compiles it again. */
function recompileResult(result: any, prefix: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }
  return compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
}

for (const [label, shapeValue] of SHAPE_VALUES) {
  test(`한 오브젝트만 건드리는 함수(${label})는 그 오브젝트 조각 파일로 옮기고 이름을 쓴다`, () => {
    const result = decompileProject(hardcodedFunctionProject(shapeValue), []);
    assert.deepEqual(result.warnings, []);

    // main.tess no longer declares the function
    assert.doesNotMatch(result.source, /^function /m);

    const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
    assert.match(fragment, /^function 점프하기\(\):$/m);
    assert.match(fragment, /^ {2}costume = "점프"$/m); // by name, not id
    assert.doesNotMatch(fragment, /qio1/); // neither force id nor the literal id remains
    // The function comes after the event blocks, at the end of the fragment file.
    assert.ok(fragment.indexOf('when start do') < fragment.indexOf('function 점프하기'));
  });

  test(`옮긴 함수(${label})를 다시 컴파일하면 원래 모양을 그대로 가리킨다`, () => {
    const result = decompileProject(hardcodedFunctionProject(shapeValue), []);
    const recompiled = recompileResult(result, 'tess-decompile-owned-');
    assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

    const hero = recompiled.project!.objects.find((o) => o.name === '주인공');
    const jump = hero!.sprite.pictures.find((p) => p.name === '점프');
    const block = JSON.parse(recompiled.project!.functions[0].content)[0][0].statements[0][0];
    assert.equal(block.type, 'change_to_some_shape');
    assert.equal(block.params[0].type, 'get_pictures');
    assert.equal(block.params[0].params[0], jump!.id);
  });

  test(`두 오브젝트를 건드리는 함수(${label})는 전역에 남고 force id 를 쓴다`, () => {
    const result = decompileProject(hardcodedFunctionProject(shapeValue, { shared: true }), []);
    assert.deepEqual(result.warnings, []);

    assert.match(result.source, /^function 점프하기\(\):$/m);
    assert.match(result.source, /^ {2}costume = "qio1"$/m); // a name would point at the wrong costume
    assert.match(result.source, /^ {2}costume = "zzz1"$/m);

    const hero = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
    const other = utf8(result.assets.find((a) => a.path === 'objects/조연.tess')!.data);
    assert.match(hero, /^costume 점프 "점프\.png" size 10 10 force id "qio1"$/m);
    assert.match(other, /^costume 구르기 "구르기\.png" size 10 10 force id "zzz1"$/m);
    assert.doesNotMatch(hero, /^function /m);
  });

  test(`전역에 남은 함수(${label})도 다시 컴파일하면 id 가 그대로 고정된다`, () => {
    const result = decompileProject(hardcodedFunctionProject(shapeValue, { shared: true }), []);
    const recompiled = recompileResult(result, 'tess-decompile-forceid-');
    assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

    const hero = recompiled.project!.objects.find((o) => o.name === '주인공');
    assert.equal(hero!.sprite.pictures.find((p) => p.name === '점프')!.id, 'qio1');

    const block = JSON.parse(recompiled.project!.functions[0].content)[0][0].statements[0][0];
    assert.equal(block.params[0], 'qio1'); // points at exactly that costume whoever calls the function
  });
}

// A function touching no resources belongs to no object and stays global.
test('모양·소리를 안 쓰는 함수는 전역에 그대로 둔다', () => {
  const project = hardcodedFunctionProject((value: any) => ({ type: 'text', params: [value] }));
  project.functions[0].content = JSON.stringify([[{
    type: 'function_create',
    params: [{ type: 'function_field_label', params: ['인사하기', null] }],
    statements: [[{ type: 'dialog', params: [{ type: 'text', params: ['안녕'] }, 'speak', null], statements: [] }]],
  }]]);

  const result = decompileProject(project, []);
  assert.match(result.source, /^function 인사하기\(\):$/m);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.doesNotMatch(fragment, /^function /m);
});

/**
 * Decompiles Entry's default object resources (costumes and sounds).
 *
 * Default resources are not inside the .ent file, so they are extracted from the installed entryjs
 * and added to the project's assets/ instead of keeping the path.
 */
function builtinObjectProject() {
  const media = (file: string) => `./bower_components/entry-js/images/media/${file}`;
  return {
    name: '엔트리봇 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    aiUtilizeBlocks: [],
    functions: [],
    objects: [{
      id: 'obj1',
      name: '엔트리봇',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'vx80',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: {
        pictures: [
          { id: 'vx80', name: '엔트리봇_걷기1', imageType: 'svg', fileurl: media('entrybot1.svg'), dimension: { width: 144, height: 246 } },
          { id: '4t48', name: '엔트리봇_걷기2', imageType: 'svg', fileurl: media('entrybot2.svg'), dimension: { width: 144, height: 246 } },
        ],
        sounds: [{ id: '8el5', name: '강아지 짖는 소리', ext: '.mp3', duration: 1.3, fileurl: media('bark.mp3') }],
      },
      script: JSON.stringify([[]]),
    }],
  };
}

test('엔트리 기본 오브젝트의 모양·소리는 entryjs 에서 꺼내 와 assets/ 에 담는다', () => {
  const result = decompileProject(builtinObjectProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/엔트리봇.tess')!.data);

  // bower_components paths must not leak into the source; no such files exist.
  assert.doesNotMatch(fragment, /bower_components/);
  // The image file is bundled, so its size is omitted: the compiler measures the image, and swapping
  // the image needs no number edits.
  assert.match(fragment, /^default costume 엔트리봇_걷기1 "assets\/image\/엔트리봇_엔트리봇_걷기1\.svg"$/m);
  assert.match(fragment, /^costume 엔트리봇_걷기2 "assets\/image\/엔트리봇_엔트리봇_걷기2\.svg"$/m);
  // Sound durations are always written; see 'sound durations always keep the original value' below.
  assert.match(fragment, /^sound 강아지_짖는_소리 "assets\/sound\/엔트리봇_강아지_짖는_소리\.mp3" for 1\.3 as "강아지 짖는 소리"$/m);

  for (const relative of ['assets/image/엔트리봇_엔트리봇_걷기1.svg', 'assets/image/엔트리봇_엔트리봇_걷기2.svg', 'assets/sound/엔트리봇_강아지_짖는_소리.mp3']) {
    const asset = result.assets.find((a) => a.path === relative);
    assert.ok(asset && asset.data.length > 0, `${relative} 의 실제 파일이 담겨 있어야 한다`);
  }
  assert.match(utf8(result.assets.find((a) => a.path === 'assets/image/엔트리봇_엔트리봇_걷기1.svg')!.data), /<svg/);
});

test('되돌린 기본 오브젝트를 다시 컴파일하면 그림 파일에서 잰 원본 크기가 나온다', () => {
  const result = decompileProject(builtinObjectProject(), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-builtin-'));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }

  const recompiled = compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

  const sprite = recompiled.project!.objects[0].sprite;
  // Entry trusts the dimension value for rendering; it must not collapse to 100x100 when a file is
  // missing. The viewBox of entrybot1/2.svg is used as-is.
  assert.deepEqual(sprite.pictures[0].dimension, { width: 144, height: 246 });
  assert.deepEqual(sprite.pictures[1].dimension, { width: 144, height: 246 });
  // The image file must ship with the work.
  assert.equal(recompiled.assets.length, 3);
});

test('모양 없이 만든 "새 오브젝트"의 _1x1.png 도 꺼내 오고, 선언된 크기를 그대로 지킨다', () => {
  // Entry trusts the project.json dimension without measuring the image; this object draws the 1x1
  // _1x1.png at 960x540. Dropping `size` from the source would shrink it to 1x1 on recompile.
  // (The folder under bower_components is entry-js or entryjs depending on the Entry version.)
  const project = builtinObjectProject();
  project.objects[0].name = '새 오브젝트';
  project.objects[0].sprite.pictures = [{
    id: 'p1x1',
    name: '새그림',
    imageType: 'png',
    fileurl: './bower_components/entryjs/images/_1x1.png',
    dimension: { width: 960, height: 540 },
  }];
  project.objects[0].sprite.sounds = [];
  project.objects[0].selectedPictureId = 'p1x1';

  const result = decompileProject(project, []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/새_오브젝트.tess')!.data);
  assert.doesNotMatch(fragment, /bower_components/);
  assert.match(fragment, /^default costume 새그림 "assets\/image\/새_오브젝트_새그림\.png" size 960 540$/m);
  assert.ok(result.assets.find((a) => a.path === 'assets/image/새_오브젝트_새그림.png')?.data.length! > 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-1x1-'));
  fs.writeFileSync(path.join(dir, 'main.tess'), result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }
  const recompiled = compileProject(result.source, { path: path.join(dir, 'main.tess'), assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(recompiled.project!.objects[0].sprite.pictures[0].dimension, { width: 960, height: 540 });
});

/**
 * Restores function definitions mixing labels and boolean parameters.
 *
 * Parameters interleaved with labels are all parsed and kept as valid reference names.
 */
const fieldLabel = (text: string, next: any) => ({ type: 'function_field_label', params: [text, next] });
const fieldString = (id: string, next: any) => ({
  type: 'function_field_string', params: [{ type: `stringParam_${id}`, params: [] }, next],
});
const fieldBoolean = (id: string, next: any) => ({
  type: 'function_field_boolean', params: [{ type: `booleanParam_${id}`, params: [null] }, next],
});

/** Project with a single head chain; body holds the function body blocks. */
function functionHeadProject(field: any, body: any[] = []): RawEntity {
  return {
    name: '함수 머리 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    aiUtilizeBlocks: [],
    objects: [],
    functions: [{
      id: 'fn1',
      content: JSON.stringify([[{ type: 'function_create', params: [field, null], statements: [body] }]]),
    }],
  };
}

const declarationOf = (field: any, body?: any[]) => decompileProject(functionHeadProject(field, body), [])
  .source.match(/^function .*/m)![0];

test('함수 머리의 라벨·판단 칸을 지나서 매개변수를 끝까지 읽는다', () => {
  // label-arg-arg: only the first label is the function name; args get auto names
  assert.equal(declarationOf(fieldLabel('스폰', fieldString('p1', fieldString('p2', null)))),
    'function 스폰(a, b):');

  // label-arg-label-arg: a middle label names the arg right after it
  assert.equal(declarationOf(fieldLabel('스폰', fieldString('p1', fieldLabel('체력', fieldString('p2', null))))),
    'function 스폰(a, 체력):');

  // label-arg-label: a label with no following arg has nothing to name
  assert.equal(declarationOf(fieldLabel('스폰', fieldString('p1', fieldLabel('체력', null)))),
    'function 스폰(a):');

  // Boolean slots are parameters too and must not end parsing.
  // They are written as `name?` so they stay boolean slots on recompile.
  assert.equal(
    declarationOf(fieldLabel('스폰', fieldBoolean('b1', fieldString('p2', fieldLabel('이름', fieldString('p3', null)))))),
    'function 스폰(a?, b, 이름):',
  );
});

test('자동 이름은 알파벳을 다 쓰면 a1, a2 로 이어진다', () => {
  const field = fieldLabel('많이', Array.from({ length: 28 })
    .reduceRight((next, _, i) => fieldString(`p${i}`, next), null));
  // x and y are builtin coordinate names, so auto names skip them.
  assert.match(declarationOf(field), /, v, w, z, a1, a2, a3, a4\):$/);
});

test('함수 본문의 매개변수 블록은 이름으로 되짚는다', () => {
  const field = fieldLabel('스폰', fieldString('p1', fieldLabel('체력', fieldBoolean('b1', null))));
  const body = [{
    type: 'dialog',
    params: [{ type: 'stringParam_p1', params: [] }, 'speak'],
    statements: [],
  }, {
    type: '_if',
    params: [{ type: 'booleanParam_b1', params: [null] }],
    statements: [[]],
  }];
  const result = decompileProject(functionHeadProject(field, body), []);
  assert.deepEqual(result.warnings, []); // no placeholders may remain
  assert.match(result.source, /^ {2}say a$/m);
  assert.match(result.source, /^ {2}if 체력:$/m);
});

test('되돌린 함수 머리는 다시 컴파일하면 원래 사슬로 돌아간다', () => {
  const field = fieldLabel('스폰', fieldString('p1', fieldLabel('체력', fieldString('p2', null))));
  const body = [{ type: 'dialog', params: [{ type: 'stringParam_p2', params: [] }, 'speak'], statements: [] }];
  const result = decompileProject(functionHeadProject(field, body), []);

  const recompiled = compileProject(result.source, { path: 'main.tess' });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

  const chain = [];
  let node = JSON.parse(recompiled.project!.functions[0].content)[0][0].params[0];
  while (node && typeof node === 'object') {
    chain.push(node.type === 'function_field_label' ? `label:${node.params[0]}` : 'param');
    node = node.params[1];
  }
  assert.deepEqual(chain, ['label:스폰', 'param', 'label:체력', 'param']);
});

test('(<판단>의 값) 은 str(판단) 으로 옮긴다', () => {
  const field = fieldLabel('스폰', fieldString('p1', null));
  const body = [{
    type: 'dialog',
    params: [{ type: 'get_boolean_value', params: [{ type: 'True', params: [null] }] }, 'speak'],
    statements: [],
  }];
  const result = decompileProject(functionHeadProject(field, body), []);
  assert.deepEqual(result.warnings, []);
  assert.match(result.source, /^ {2}say str\(true\)$/m);
});

test('값 칸에 바로 꽂힌 판단은 판단 그대로, 글자 TRUE 는 글자로 옮긴다', () => {
  const field = fieldLabel('스폰', fieldString('p1', null));
  const body = [
    { type: 'dialog', params: [{ type: 'is_press_some_key', params: ['32', null] }, 'speak'], statements: [] },
    { type: 'dialog', params: [{ type: 'text', params: ['TRUE'] }, 'speak'], statements: [] },
  ];
  const result = decompileProject(functionHeadProject(field, body), []);
  assert.match(result.source, /^ {2}say key_down\("space"\)$/m);
  assert.match(result.source, /^ {2}say "TRUE"$/m);
});

test('when 본문은 한 단 들여쓰고, 선언 뭉치 뒤에는 두 줄을 띄운다', () => {
  // In fragment files the when header is at level 0; bodies must still be indented one level.
  const result = decompileProject(minimalProject(1), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.equal(fragment, 'x = 10\n\n\nwhen start do\n  wait 1\nend\n');
});

test('파일을 담은 모양은 크기를 적지 않고, 1×1 빈 그림만 예외다', () => {
  // Sizes are omitted by default because the compiler measures files. The _1x1.png of an object
  // created without a costume is an exception: its measured 1x1 is not the real size.
  const project = builtinObjectProject();
  project.objects[0].sprite.pictures.push({
    id: 'p1x1',
    name: '새그림',
    imageType: 'png',
    fileurl: './bower_components/entryjs/images/_1x1.png',
    dimension: { width: 960, height: 540 },
  });

  const result = decompileProject(project, []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/엔트리봇.tess')!.data);
  assert.match(fragment, /^default costume 엔트리봇_걷기1 "assets\/image\/엔트리봇_엔트리봇_걷기1\.svg"$/m);
  assert.match(fragment, /^sound 강아지_짖는_소리 "assets\/sound\/엔트리봇_강아지_짖는_소리\.mp3" for 1\.3 as "강아지 짖는 소리"$/m);
  assert.match(fragment, /^costume 새그림 "assets\/image\/엔트리봇_새그림\.png" size 960 540$/m);
});

// The option keeps the original dimension in the source (when the image is unavailable or must
// match the original pixel for pixel).
test('sizes 옵션을 켜면 모든 모양에 size 가로 세로 를 적는다', () => {
  const result = decompileProject(builtinObjectProject(), [], { sizes: true });
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/엔트리봇.tess')!.data);

  assert.match(fragment, /^default costume 엔트리봇_걷기1 "assets\/image\/엔트리봇_엔트리봇_걷기1\.svg" size 144 246$/m);
  assert.match(fragment, /^costume 엔트리봇_걷기2 "assets\/image\/엔트리봇_엔트리봇_걷기2\.svg" size 144 246$/m);
  // Sound durations are independent of this option; they are always written.
  assert.match(fragment, /^sound 강아지_짖는_소리 "assets\/sound\/엔트리봇_강아지_짖는_소리\.mp3" for 1\.3 as "강아지 짖는 소리"$/m);
});

/**
 * Text box size is always written when decompiling.
 *
 * For wrapping text boxes the rendered size differs widely from an estimate based on character
 * count, so the actual 'size width height' is always written.
 */
function textBoxProject(entityExtra: RawEntity = {}): RawEntity {
  return {
    name: '글상자 크기 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '안내문',
      objectType: 'textBox',
      scene: 'scene1',
      rotateMethod: 'free',
      text: '이름:\n\n죄목:',
      entity: {
        x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true,
        colour: '#000000', bgColor: '#ffffff', font: '13.98px Nanum Gothic', fontSize: 13.98,
        lineBreak: true, width: 65.49, height: 104.65, ...entityExtra,
      },
      sprite: { pictures: [], sounds: [] },
      script: JSON.stringify([[]]),
    }],
  };
}

test('글상자는 옵션 없이도 size 가로 세로 를 적는다', () => {
  const result = decompileProject(textBoxProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/안내문.tess')!.data);

  assert.match(fragment, /^size 65\.49 104\.65$/m);
});

test('되돌린 글상자를 다시 컴파일하면 원본 틀 크기가 그대로 나온다', () => {
  const result = decompileProject(textBoxProject(), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-textbox-'));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }

  const recompiled = compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

  const { entity } = recompiled.project!.objects[0];
  assert.equal(entity.width, 65.49);
  assert.equal(entity.height, 104.65);
  assert.equal(entity.lineBreak, true);
});

// ---------------------------------------------------------------------------
//  Numbers in text blocks
//
//  Entry's number and text blocks are the same primitive that returns the typed text
//  (block_entry.js); only the input slot differs. Numbers in conditions, expressions and function
//  arguments are written as numbers, not quoted strings.
// ---------------------------------------------------------------------------
function numberShapeProject() {
  const startHat = () => ({ type: 'when_run_button_click', params: [null], statements: [] });
  const text = (value: any) => ({ type: 'text', params: [value] });
  const number = (value: any) => ({ type: 'number', params: [value] });
  const compare = (left: any, op: any, right: any) => ({ type: 'boolean_basic_operator', params: [left, op, right] });
  const calc = (left: any, op: any, right: any) => ({ type: 'calc_basic', params: [left, op, right] });

  return {
    name: '숫자 모양 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [
      { id: 'v1', name: '단계', value: 0 },
      { id: 'l1', name: '기록', variableType: 'list', array: [{ data: 'ㄱ' }] },
    ],
    messages: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'pic1',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: {
        pictures: [{ id: 'pic1', name: '기본', fileurl: null, dimension: { width: 10, height: 10 } }],
        sounds: [],
      },
      script: JSON.stringify([[
        startHat(),
        // number in a condition
        { type: '_if', params: [compare({ type: 'get_variable', params: ['v1'] }, 'EQUAL', text('14'))], statements: [[]] },
        // number in a parenthesised expression
        { type: 'set_variable', params: ['v1', calc(text('3'), 'MULTI', calc(text('2'), 'PLUS', number('5')))], statements: [] },
        // function argument
        { type: 'func_fn1', params: [text('7'), null], statements: [] },
        // list index
        { type: 'remove_value_from_list', params: [text('3'), 'l1', null], statements: [] },
        // values whose text changes when rewritten stay strings
        { type: 'dialog', params: [text('007'), 'speak', null], statements: [] },
      ]]),
    }],
    functions: [{
      id: 'fn1',
      content: JSON.stringify([[{
        type: 'function_create',
        params: [{
          type: 'function_field_label',
          params: ['더하기', { type: 'function_field_string', params: [{ type: 'stringParam_a' }, null] }],
        }],
        statements: [[]],
      }]]),
    }],
  };
}

test('판단값 · 계산식 · 함수 인수 · 순번 안의 숫자는 숫자로 되돌아온다', () => {
  const result = decompileProject(numberShapeProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^ {2}if \(단계 == 14\):$/m);                 // condition
  assert.match(fragment, /^ {2}단계 = \(3 \* \(2 \+ 5\)\)$/m);         // parenthesised expression
  assert.match(fragment, /^ {2}더하기\(7\)$/m);                        // function argument
  assert.match(fragment, /^ {2}remove 기록\[3\]$/m);                  // indices are 1-based as in Entry, so they are copied as-is
  assert.doesNotMatch(fragment, /"14"|"2"|"7"/);

  // values whose text changes when rewritten stay strings
  assert.match(fragment, /^ {2}say "007"$/m);
});

test('변수 · 리스트 · 표의 값은 다시 컴파일해도 글자가 그대로다', () => {
  const values = ['0010', '00', '007', '-01', '-0', '1.0', '0.50', '0.0000001', '12345678901234567890', '0', '-5', '1.5', '14', 'a'];
  const project = {
    name: '글자값',
    scenes: [{ id: 's1', name: '장면 1' }],
    variables: [
      ...values.map((value, index) => ({ id: `v${index}`, name: `값${index}`, value, variableType: 'variable', object: null })),
      { id: 'l1', name: '목록', variableType: 'list', object: null, array: values.map((data) => ({ data })) },
    ],
    tables: [{ id: 't1', name: '표', fields: ['ㄱ'], data: values.map((value) => [value]) }],
    objects: [],
    functions: [],
  };
  const { source } = decompileProject(project, []);
  const built = compileProject(source, { path: 'main.tess' }).project!;
  const named = (name: string) => built.variables.find((variable) => variable.name === name)!;

  assert.deepEqual(values.map((_, index) => String(named(`값${index}`).value)), values);
  assert.deepEqual(named('목록').array!.map((item) => String(item.data)), values);
  assert.deepEqual(built.tables[0]!.data.map((row) => String(row[0])), values);
  assert.match(source, /^var 값0 = "0010"$/m);
  assert.match(source, /^var 값12 = 14$/m);
});

test('숫자로 되돌린 코드는 다시 컴파일해도 값이 그대로다', () => {
  const result = decompileProject(numberShapeProject(), []);
  const recompiled = recompileResult(result, 'tess-decompile-number-');
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

  const thread = JSON.parse(recompiled.project!.objects[0].script)[0];
  const condition = thread.find((b: any) => b.type === '_if').params[0];
  // Entry returns the typed text for both number and text blocks; values must match.
  assert.equal(condition.params[2].params[0], '14');
  const assign = thread.find((b: any) => b.type === 'set_variable').params[1];
  assert.equal(assign.params[0].params[0], '3');
  assert.equal(assign.params[2].params[0].params[0], '2');
});

// ---------------------------------------------------------------------------
//  Exponent notation
//
//  Tess number literals are only `digit+ ("." digit+)?`, so `1e-10` cannot be read as a number.
// ---------------------------------------------------------------------------
function exponentProject(entityX: number) {
  const startHat = () => ({ type: 'when_run_button_click', params: [null], statements: [] });
  const text = (value: any) => ({ type: 'text', params: [value] });
  const calc = (left: any, op: any, right: any) => ({ type: 'calc_basic', params: [left, op, right] });

  return {
    name: '지수 표기 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [{ id: 'v1', name: '값', value: 0 }],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'pic1',
      entity: { x: entityX, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: {
        pictures: [{ id: 'pic1', name: '기본', fileurl: null, dimension: { width: 10, height: 10 } }],
        sounds: [],
      },
      script: JSON.stringify([[
        startHat(),
        { type: 'set_variable', params: ['v1', calc(text('1.6059043836821613e-10'), 'MULTI', text('2')), null], statements: [] },
      ]]),
    }],
  };
}

test('지수 표기 값은 글자 그대로 두고 되돌린 소스는 다시 컴파일된다', () => {
  const result = decompileProject(exponentProject(0) as unknown as RawEntity, []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^ {2}값 = \("1\.6059043836821613e-10" \* 2\)$/m);

  const recompiled = recompileResult(result, 'tess-decompile-exponent-');
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e: any) => e.message).join('\n'));

  // Entry returns the typed text for both number and text blocks; values must match.
  const thread = JSON.parse(recompiled.project!.objects[0].script)[0];
  const assign = thread.find((b: any) => b.type === 'set_variable').params[1];
  assert.equal(assign.params[0].params[0], '1.6059043836821613e-10');
});

test('지수 표기로 적히는 수는 소수점 표기로 펴서 적는다', () => {
  const result = decompileProject(exponentProject(1e-7) as unknown as RawEntity, []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^x = 0\.0000001$/m);

  const recompiled = recompileResult(result, 'tess-decompile-exponent-x-');
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e: any) => e.message).join('\n'));
  assert.equal(recompiled.project!.objects[0].entity.x, 1e-7);
});

// Sound duration (get_sound_duration) and colour picker slots (text_color) decompile without placeholders.
test('소리 길이와 색 고르기 칸을 되돌리고 다시 컴파일한다', () => {
  const project = {
    name: 't',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [{ id: 'v1', name: '길이', value: 0 }],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '점수판',
      objectType: 'textBox',
      scene: 'scene1',
      rotateMethod: 'free',
      text: '가',
      entity: {
        x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true,
        colour: '#000000', bgColor: '#ffffff', font: '20px Nanum Gothic', fontSize: 20,
      },
      sprite: {
        pictures: [],
        sounds: [{ id: 'snd1', name: '점프음', fileurl: null, ext: '.mp3', duration: 2.5 }],
      },
      script: JSON.stringify([[
        { type: 'when_run_button_click', params: [null], statements: [] },
        { type: 'set_variable', params: ['v1', { type: 'get_sound_duration', params: [null, 'snd1', null] }], statements: [] },
        { type: 'text_change_font_color', params: [{ type: 'text_color', params: ['#16d8a3'] }, null], statements: [] },
      ]]),
    }],
  };

  const result = decompileProject(project, []);
  assert.deepEqual([...result.warnings], []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/점수판.tess')!.data);
  assert.match(fragment, /^ {2}길이 = sound_duration\("점프음"\)$/m);
  assert.match(fragment, /^ {2}font_color = #16d8a3$/m);
  assert.doesNotMatch(fragment, /\[decompile/);

  const recompiled = recompileResult(result, 'tess-decompile-sound-');
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));
  const thread = JSON.parse(recompiled.project!.objects[0].script)[0];
  const duration = thread.find((b: any) => b.type === 'set_variable').params[1];
  assert.equal(duration.type, 'get_sound_duration');
  // Sound ids are reassigned, but must still point at the same sound.
  assert.equal(duration.params[1], recompiled.project!.objects[0].sprite.sounds[0].id);
  assert.equal(thread.find((b: any) => b.type === 'text_change_font_color').params[0], '#16d8a3');
});

// get_sound_speed maps to a Tess builtin; a placeholder in arithmetic would yield NaN and a wait
// condition that is never true.
test('sound_speed 를 되돌리고 다시 컴파일한다', () => {
  const project = minimalProject(1);
  project.variables.push({ id: 'v1', name: '속도', value: 0, object: null });
  project.objects[0].script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    { type: 'set_variable', params: ['v1', { type: 'get_sound_speed', params: [null] }], statements: [] },
  ]]);

  const result = decompileProject(project, []);
  assert.deepEqual([...result.warnings], []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.match(fragment, /^ {2}속도 = sound_speed$/m);
  assert.doesNotMatch(fragment, /\[decompile/);

  const recompiled = recompileResult(result, 'tess-decompile-soundspeed-');
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));
  const thread = JSON.parse(recompiled.project!.objects[0].script)[0];
  assert.equal(thread.find((b: any) => b.type === 'set_variable').params[1].type, 'get_sound_speed');
});

// Stripping leading digits would turn "1.png", "2.png", "3.png" into one name plus suffixes,
// mismatching the originals.
test('숫자로 시작하는 모양 이름도 숫자를 잃지 않는다', () => {
  const picture = (id: string, name: string) => ({ id, name, fileurl: null, dimension: { width: 10, height: 10 } });
  const project = {
    name: 't',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'p1',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [picture('p1', '3.png'), picture('p2', '1.png'), picture('p3', '2.png')], sounds: [] },
      script: JSON.stringify([[
        { type: 'when_run_button_click', params: [null], statements: [] },
        { type: 'change_to_some_shape', params: [{ type: 'get_pictures', params: ['p3'] }, null], statements: [] },
      ]]),
    }],
  };

  const result = decompileProject(project, []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.match(fragment, /^default costume costume_3_png /m);
  assert.match(fragment, /^costume costume_1_png /m);
  assert.match(fragment, /^costume costume_2_png /m);
  // The referenced costume must match the original ("2.png").
  assert.match(fragment, /^ {2}costume = "costume_2_png"$/m);
});

// ---------------------------------------------------------------------------
//  Registration point (Entry regX/regY)
//
//  An object's x/y places its registration point, not the image centre, on the stage. Entry sets
//  this point when the object is created and never changes it; the default is the costume centre.
//  A moved point changes what x/y mean, so it must be kept.
// ---------------------------------------------------------------------------
function centerProject(regX: any, regY: any) {
  return {
    name: '중심점 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'pic1',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true, regX, regY },
      sprite: {
        pictures: [{ id: 'pic1', name: '기본', fileurl: null, dimension: { width: 144, height: 246 } }],
        sounds: [],
      },
      script: JSON.stringify([[]]),
    }],
  };
}

test('옮겨진 중심점은 center 가로 세로 로 되돌아온다', () => {
  const result = decompileProject(centerProject(461.84, 116.7), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.match(fragment, /^center 461\.84 116\.7$/m);
});

test('중심점이 모양 한가운데면 center 줄을 적지 않는다', () => {
  const result = decompileProject(centerProject(72, 123), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.doesNotMatch(fragment, /^center /m);
});

test('되돌린 중심점을 다시 컴파일하면 regX/regY 가 그대로 나온다', () => {
  const result = decompileProject(centerProject(461.84, 116.7), []);
  const recompiled = recompileResult(result, 'tess-decompile-center-');
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

  const { entity } = recompiled.project!.objects[0];
  assert.equal(entity.regX, 461.84);
  assert.equal(entity.regY, 116.7);
  // Must differ from the default (costume centre).
  assert.notEqual(entity.regX, 72);
});

test('center 를 안 적으면 모양 한가운데가 기본값이다', () => {
  const result = decompileProject(centerProject(72, 123), []);
  const recompiled = recompileResult(result, 'tess-decompile-center-default-');
  const { entity } = recompiled.project!.objects[0];
  assert.equal(entity.regX, 72);
  assert.equal(entity.regY, 123);
});

test('크기를 모르는 글상자는 size 줄을 적지 않는다', () => {
  const project = textBoxProject();
  delete project.objects[0].entity.width;
  delete project.objects[0].entity.height;

  const result = decompileProject(project, []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/안내문.tess')!.data);
  assert.doesNotMatch(fragment, /^size /m);
});

test('판단 매개변수는 이름? 로 되돌아오고, 다시 컴파일해도 판단 칸이다', () => {
  const field = fieldLabel('스폰', fieldString('p1', fieldLabel('살았나', fieldBoolean('b1', null))));
  const body = [{ type: '_if', params: [{ type: 'booleanParam_b1', params: [null] }], statements: [[]] }];
  const result = decompileProject(functionHeadProject(field, body), []);
  assert.match(result.source, /^function 스폰\(a, 살았나\?\):$/m);
  assert.match(result.source, /^ {2}if 살았나:$/m); // used without ? in the body

  const recompiled = compileProject(result.source, { path: 'main.tess' });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));
  const chain = [];
  let node = JSON.parse(recompiled.project!.functions[0].content)[0][0].params[0];
  while (node && typeof node === 'object') {
    chain.push(node.type === 'function_field_label' ? `label:${node.params[0]}` : node.type);
    node = node.params[1];
  }
  assert.deepEqual(chain,
    ['label:스폰', 'function_field_string', 'label:살았나', 'function_field_boolean']);
});

// ---------------------------------------------------------------------------
//  Resource file name collisions
//
//  Costume and sound names are per object. Auto names such as "새그림" repeat across objects, so
//  using them as file names directly would let a later file overwrite an earlier one.
// ---------------------------------------------------------------------------
function samePictureNameProject(sceneCount = 1) {
  const scenes = sceneCount === 1
    ? [{ id: 'scene1', name: '장면 1' }]
    : [{ id: 'scene1', name: '장면 1' }, { id: 'scene2', name: '장면 2' }];

  const object = (id: string, name: string, sceneId: any, fileurl: any) => ({
    id,
    name,
    objectType: 'sprite',
    scene: sceneId,
    rotateMethod: 'free',
    selectedPictureId: `${id}_pic`,
    entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
    sprite: {
      // Both objects use the name "새그림", but the files differ.
      pictures: [{ id: `${id}_pic`, name: '새그림', imageType: 'png', fileurl, dimension: { width: 4, height: 4 } }],
      sounds: [{ id: `${id}_snd`, name: '소리', ext: '.mp3', duration: 1, fileurl: `${fileurl}.mp3` }],
    },
    script: JSON.stringify([[]]),
  });

  return {
    name: '이름 겹침 테스트',
    speed: 60,
    scenes,
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [
      object('obj1', '치로', 'scene1', 'temp/aa/bb/image/aaa.png'),
      object('obj2', '엔트리봇', sceneCount === 1 ? 'scene1' : 'scene2', 'temp/cc/dd/image/ccc.png'),
    ],
  };
}

/** Fake tar entries with distinct content for each fileurl in project.json. */
const fakeEntries = (project: any) => (project.objects ?? []).flatMap((object: any) => [
  ...(object.sprite.pictures ?? []).map((p: any) => ({ name: p.fileurl, data: Buffer.from(object.name + ' 그림') })),
  ...(object.sprite.sounds ?? []).map((s: any) => ({ name: s.fileurl, data: Buffer.from(object.name + ' 소리') })),
]);

test('모양 이름이 겹쳐도 오브젝트 이름을 붙여서 파일이 안 덮인다', () => {
  const project = samePictureNameProject(1);
  const result = decompileProject(project, fakeEntries(project));

  const images = result.assets.filter((a) => a.path.startsWith('assets/image/')).map((a) => a.path);
  assert.deepEqual(images.sort(), ['assets/image/엔트리봇_새그림.png', 'assets/image/치로_새그림.png']);

  // The two files' contents must differ (neither overwrote the other).
  const contents = result.assets
    .filter((a) => a.path.startsWith('assets/image/'))
    .map((a) => utf8(a.data));
  assert.equal(new Set(contents).size, 2);

  // Each object's fragment file points at its own file.
  const chiro = utf8(result.assets.find((a) => a.path === 'objects/치로.tess')!.data);
  assert.match(chiro, /"assets\/image\/치로_새그림\.png"/);
});

test('장면이 여러 개면 리소스도 장면별 폴더로 나눈다', () => {
  const project = samePictureNameProject(2);
  const result = decompileProject(project, fakeEntries(project));

  const paths = result.assets.map((a) => a.path).filter((p) => p.startsWith('assets/'));
  assert.deepEqual(paths.sort(), [
    'assets/image/장면_1/치로_새그림.png',
    'assets/image/장면_2/엔트리봇_새그림.png',
    'assets/sound/장면_1/치로_소리.mp3',
    'assets/sound/장면_2/엔트리봇_소리.mp3',
  ]);
});

test('여러 모양이 같은 파일을 쓰면 한 번만 저장한다', () => {
  const project = samePictureNameProject(1);
  // Make both objects point at the same file.
  project.objects[1].sprite.pictures[0].fileurl = project.objects[0].sprite.pictures[0].fileurl;
  const result = decompileProject(project, fakeEntries(project));

  const images = result.assets.filter((a) => a.path.startsWith('assets/image/'));
  assert.equal(images.length, 1);
  // Both fragment files point at that one file.
  for (const name of ['치로', '엔트리봇']) {
    const fragment = utf8(result.assets.find((a) => a.path === `objects/${name}.tess`)!.data);
    assert.match(fragment, new RegExp(images[0].path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('경로가 그래도 겹치면 뒤에 번호를 붙인다', () => {
  // Object names are deduplicated earlier; this checks the final safeguard still runs.
  const project = samePictureNameProject(1);
  project.objects[1].name = '치로'; // same name -> safeIdentifier renames it to 치로_2
  const result = decompileProject(project, fakeEntries(project));

  const images = result.assets.filter((a) => a.path.startsWith('assets/image/')).map((a) => a.path);
  assert.equal(images.length, 2);
  assert.equal(new Set(images).size, 2, images.join(', '));
});

test('숫자 모양의 유니코드 글자(¼·²)는 이름에서 _ 로 바뀌어 다시 컴파일된다', () => {
  const project = minimalProject(1);
  project.variables = [{ id: 'v1', name: '3ì¼ ì¤í²', value: 0, variableType: 'variable' }];
  const result = decompileProject(project, [], { inline: true });
  assert.match(result.source, /^var var_3ì_ì_í as "3ì¼ ì¤í²"/m);
  const compiled = compileProject(result.source, { path: 'main.tess' });
  assert.deepEqual(compiled.errors, []);
});

// --- Vector costumes use the PNG Entry saved -------------------------------------
//
// Entry's vector painter accepts images larger than the canvas and captures the screen as PNG on
// save after the user positions them, but the SVG is re-centred, so the position is only in the PNG.

/** Project with one SVG costume. `withPng` also includes the PNG Entry saved alongside. */
function svgPictureProject(): RawEntity {
  const project = minimalProject(1);
  project.objects[0].sprite.pictures = [{
    id: 'pic1',
    name: '배경',
    filename: 'aaaa',
    imageType: 'svg',
    fileurl: 'temp/aa/aa/image/aaaa.svg',
    dimension: { width: 960, height: 540 },
  }];
  project.objects[0].selectedPictureId = 'pic1';
  return project;
}

const svgEntries = (withPng: any) => [
  { name: 'temp/aa/aa/image/aaaa.svg', data: Buffer.from('<svg viewBox="0 0 1100 670"></svg>') },
  ...(withPng ? [{ name: 'temp/aa/aa/image/aaaa.png', data: Buffer.from('가운데로 안 옮겨진 그림') }] : []),
];

test('SVG 모양은 기본적으로 엔트리가 함께 저장한 PNG 로 가져온다', () => {
  const result = decompileProject(svgPictureProject(), svgEntries(true));

  const images = result.assets.filter((a) => a.path.startsWith('assets/image/'));
  assert.deepEqual(images.map((a) => a.path), ['assets/image/주인공_배경.png']);
  assert.equal(utf8(images[0].data), '가운데로 안 옮겨진 그림');

  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.match(fragment, /default costume 배경 "assets\/image\/주인공_배경\.png"/);
});

test('--keep-svg 를 주면 SVG 를 그대로 가져온다', () => {
  const result = decompileProject(svgPictureProject(), svgEntries(true), { keepSvg: true });

  const images = result.assets.filter((a) => a.path.startsWith('assets/image/'));
  assert.deepEqual(images.map((a) => a.path), ['assets/image/주인공_배경.svg']);
  assert.match(utf8(images[0].data), /<svg/);
});

test('함께 저장한 PNG 가 없으면 SVG 를 그대로 가져온다', () => {
  const result = decompileProject(svgPictureProject(), svgEntries(false));

  const images = result.assets.filter((a) => a.path.startsWith('assets/image/'));
  assert.deepEqual(images.map((a) => a.path), ['assets/image/주인공_배경.svg']);
});

// ---------------------------------------------------------------------------
//  Function local variables
// ---------------------------------------------------------------------------
/** project.json with one function holding local variables; globals adds global variables. */
function funcLocalProject(
  localVariables: any[],
  body: any[],
  globals: RawEntity[] = [],
): RawEntity {
  const field = fieldLabel('계산', fieldString('p1', null));
  return {
    name: '지역 변수 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: globals,
    messages: [],
    aiUtilizeBlocks: [],
    objects: [],
    functions: [{
      id: 'fn1',
      localVariables,
      useLocalVariables: localVariables.length > 0,
      content: JSON.stringify([[{ type: 'function_create', params: [field, null], statements: [body] }]]),
    }],
  };
}

const getLocal = (id: string) => ({ type: 'get_func_variable', params: [id, null], statements: [] });
const setLocal = (id: string, value: any) => ({
  type: 'set_func_variable',
  params: [id, { type: 'number', params: [String(value)] }, null],
  statements: [],
});

test('함수 지역 변수는 이름을 되찾아 몸통 맨 위에 var 로 선언된다', () => {
  const project = funcLocalProject(
    [{ name: '누적', value: 0, id: 'fn1_a' }],
    [setLocal('fn1_a', 3), { type: 'dialog', params: [getLocal('fn1_a'), 'speak'], statements: [] }],
  );
  const result = decompileProject(project, []);

  assert.deepEqual(result.warnings, []);
  assert.match(result.source, /^function 계산\(a\):\n {2}var 누적 = 0\n {2}누적 = 3\n {2}say 누적$/m);
});

test('지역 변수 이름이 매개변수·전역과 겹치면 다른 이름을 준다', () => {
  const project = funcLocalProject(
    [{ name: 'a', value: 0, id: 'fn1_a' }, { name: '점수', value: 0, id: 'fn1_b' }],
    [setLocal('fn1_a', 1), setLocal('fn1_b', 2)],
    [{ id: 'g1', name: '점수', variableType: 'variable', value: 0, object: null }],
  );
  const result = decompileProject(project, []);

  assert.match(result.source, /^ {2}var a_2 as "a" = 0$/m);
  assert.match(result.source, /^ {2}var 점수_2 as "점수" = 0$/m);
});

test('이름으로 쓸 수 없는 낱말은 뒤에 _ 를 붙여 되돌린다', () => {
  const project = funcLocalProject(
    [{ name: 'skip', value: 0, id: 'fn1_a' }],
    [setLocal('fn1_a', 1)],
  );
  const result = decompileProject(project, []);

  assert.match(result.source, /^ {2}var skip_ as "skip" = 0$/m);
  assert.match(result.source, /^ {2}skip_ = 1$/m);
});

test('지역 변수 이름이 내장 이름과 겹치면 내장 이름을 가리지 않게 비껴 준다', () => {
  const coordinate = { type: 'coordinate_object', params: [null, 'self', null, 'x'], statements: [] };
  const project = funcLocalProject(
    [{ name: 'x', value: 0, id: 'fn1_a' }],
    [{ type: 'set_func_variable', params: ['fn1_a', coordinate, null], statements: [] }],
  );
  const result = decompileProject(project, []);

  // A local named `x` would make `x = x` read the coordinate on the right as the local too.
  assert.match(result.source, /^ {2}var x_ as "x" = 0$/m);
  assert.match(result.source, /^ {2}x_ = x$/m);

  const recompiled = compileProject(result.source, { path: 'main.tess' });
  assert.deepEqual(recompiled.errors, []);
  const fn = recompiled.project!.functions[0];
  assert.deepEqual(fn.localVariables.map((v: any) => v.name), ['x']);
  // The `x` on the right must come back as the coordinate block, not the local.
  const body = JSON.parse(fn.content as unknown as string)[0][0].statements[0];
  const assignment = body[body.length - 1];
  assert.equal(assignment.params[1].type, 'coordinate_object');
  assert.deepEqual(assignment.params[1].params, [null, 'self', null, 'x']);
});

test('내장 이름과 겹치는 전역 변수·함수 이름도 비껴 준다', () => {
  const project = funcLocalProject(
    [],
    [],
    [{ id: 'g1', name: 'size', variableType: 'variable', value: 0, object: null }],
  );
  const result = decompileProject(project, []);

  assert.match(result.source, /^var size_ as "size" = 0$/m);
});

test('되돌린 지역 변수는 다시 컴파일해도 함수의 지역 변수로 남는다', () => {
  const project = funcLocalProject(
    [{ name: '누적', value: 0, id: 'fn1_a' }],
    [setLocal('fn1_a', 3), { type: 'dialog', params: [getLocal('fn1_a'), 'speak'], statements: [] }],
  );
  const result = decompileProject(project, []);

  const recompiled = compileProject(result.source, { path: 'main.tess' });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(recompiled.project!.functions[0].localVariables.map((v) => v.name), ['누적']);
});

test('함수 정의 앞에 주석 블록이 놓여 있어도 정의를 찾아낸다', () => {
  // The workspace keeps one thread per stack, ordered by position; a comment
  // parked above the definition comes first.
  const project = funcLocalProject(
    [{ name: '누적', value: 0, id: 'fn1_a' }],
    [setLocal('fn1_a', 3)],
  );
  const content = JSON.parse(project.functions[0].content);
  project.functions[0].content = JSON.stringify([
    [{ id: 'c1', type: 'comment', value: '메모', params: [], statements: [] }],
    content[0],
  ]);
  const result = decompileProject(project, []);

  assert.match(result.source, /^function 계산\(a\):\n {2}var 누적 = 0\n {2}누적 = 3\nend$/m);
});

// --- Names and storage scope -----------------------------------------------------
// Entry names may contain characters Tess identifiers cannot, and blocks such as "switch costume"
// look up by that name at run time. The original name is kept with `as` and restored on recompile.
function namedResourceProject() {
  const project = minimalProject();
  project.objects[0].sprite.pictures = [
    { id: 'pic1', name: '상호작용1*1', filename: 'a', fileurl: 'a.png', dimension: { width: 4, height: 4 } },
  ];
  project.objects[0].sprite.sounds = [
    { id: 'snd1', name: 'snd_select.mp3', filename: 'b', fileurl: 'b.mp3', duration: 1 },
  ];
  project.objects[0].selectedPictureId = 'pic1';
  project.objects[0].script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: 'change_to_some_shape',
      params: [{ type: 'text', params: ['상호작용1*1'], statements: [] }, null],
      statements: [],
    },
  ]]);
  return project;
}

/** Contents of one object's fragment file. */
function fragmentOf(result: any, name = '주인공') {
  return utf8(result.assets.find((a: any) => a.path === `objects/${name}.tess`).data);
}

test('식별자로 적을 수 없는 모양 · 소리 이름은 as 로 남긴다', () => {
  const fragment = fragmentOf(decompileProject(namedResourceProject(), []));
  assert.match(fragment, /costume 상호작용1_1 "[^"]+"( size \d+ \d+)? as "상호작용1\*1"/);
  assert.match(fragment, /sound snd_select "[^"]+"( for \d+)? as "snd_select\.mp3"/);
});

test('as 로 남긴 이름은 다시 컴파일해도 그대로 붙는다', () => {
  const result = decompileProject(namedResourceProject(), []);
  const recompiled = recompileResult(result, 'tess-decompile-asname-');
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

  const object = recompiled.project!.objects.find((o) => o.name === '주인공');
  assert.deepEqual(object!.sprite.pictures.map((p) => p.name), ['상호작용1*1']);
  assert.deepEqual(object!.sprite.sounds.map((s) => s.name), ['snd_select.mp3']);
  // Only one name exists, so both spellings point at one costume; the list must not grow.
  assert.equal(object!.sprite.pictures.length, 1);
});

test('공유 · 실시간 변수는 shared · realtime 로 적고 그대로 되돌아온다', () => {
  const project = minimalProject();
  project.variables = [
    {
      id: 'v1', name: '순위(공유)', variableType: 'list', array: [], object: null,
      isCloud: true, isRealTime: false, cloudDate: false, visible: false, value: 0, x: 0, y: 0,
    },
    {
      id: 'v2', name: '접속자', variableType: 'variable', object: null,
      isCloud: false, isRealTime: true, cloudDate: false, visible: false, value: 0, x: 0, y: 0,
    },
  ];
  const result = decompileProject(project, []);
  assert.match(result.source, /^shared list 순위_공유 as "순위\(공유\)" = \[\]$/m);
  assert.match(result.source, /^realtime var 접속자 = 0$/m);

  const recompiled = recompileResult(result, 'tess-decompile-cloud-');
  assert.deepEqual(recompiled.errors, []);
  const list = recompiled.project!.variables.find((v) => v.name === '순위(공유)');
  const variable = recompiled.project!.variables.find((v) => v.name === '접속자');
  assert.equal(list!.isCloud, true);
  assert.equal(list!.isRealTime, false);
  assert.equal(variable!.isRealTime, true);
  assert.equal(variable!.isCloud, false);
});

test('공유 · 실시간은 오브젝트 안의 변수에는 붙일 수 없다', () => {
  const source = 'scene "s":\n  object "o":\n    shared var 점수 = 0\n  end\nend';
  const result = compileProject(source, { path: 'main.tess' });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /전역 선언에만 붙일 수 있습니다/);
});

test('작품에 없는 변수 id 를 가리키는 블록은 선언을 되살려서 컴파일된다', () => {
  const project = minimalProject();
  project.objects[0].script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    { type: 'set_variable', params: ['지워진id', { type: 'number', params: ['1'], statements: [] }, null], statements: [] },
  ]]);
  const result = decompileProject(project, []);
  assert.match(result.source, /^var missing_var_지워진id = 0$/m);

  const recompiled = recompileResult(result, 'tess-decompile-missing-');
  assert.deepEqual(recompiled.errors, []);
});

// --- Tables ----------------------------------------------------------------------
test('테이블 블록은 컴파일한 뒤 되돌려도 글자 하나까지 그대로다', () => {
  const body = [
    'in 점수표 add row',
    'in 점수표 add column',
    'in 점수표 insert row at 2',
    'in 점수표 insert column at 2',
    'remove 점수표 row 1',
    'remove 점수표 column 1',
    '점수표[1, "점수"] = 5',
    '점수표["B2"] = 6',
    'save 점수표',
    'show 점수표',
    'show 점수표 for 3',
    'show 점수표 chart 1',
    'hide chart',
    'say 점수표[1, "점수"]',
    'say 점수표["B2"]',
    'say row_count(점수표)',
    'say column_count(점수표)',
    'say last_row(점수표, "점수")',
    'say sum(점수표, "점수")',
    'say average(점수표, "점수")',
    'say maximum(점수표, "점수")',
    'say minimum(점수표, "점수")',
    'say stdev(점수표, "점수")',
    'say median(점수표, "점수")',
    'say correlation(점수표, "이름", "점수")',
    'say lookup(점수표, "이름", "철수", "점수")',
  ];
  const source = `table 점수표:
  columns "이름", "점수"
  row "철수", 10
end

scene "s":
  object "o":
    when start do
${body.map((line) => `      ${line}`).join('\n')}
    end
  end
end`;

  const compiled = compileProject(source, { path: 'main.tess' });
  assert.deepEqual(compiled.errors, [], compiled.errors.map((e) => e.message).join('\n'));

  const back = decompileProject(compiled.project!, []);
  assert.deepEqual(back.warnings, []);
  assert.match(back.source, /^table 점수표:\n {2}columns "이름", "점수"\n {2}row "철수", 10\nend$/m);
  const fragment = utf8(back.assets.find((a) => a.path === 'objects/o.tess')!.data);
  assert.equal(
    fragment.trim(),
    ['when start do', ...body.map((line) => `  ${line}`), 'end'].join('\n'),
  );
});

/**
 * Tables of works saved on the site store each row as `{ key, value }` (row number and cells).
 * Reading them as plain cell arrays would stop decompiling.
 */
test('표의 줄이 {key, value} 로 담겨 와도 되돌린다', () => {
  const project = minimalProject();
  project.tables = [{
    id: 'tb',
    name: '점수표',
    fields: ['이름', '점수'],
    data: [
      { key: 'r1', value: ['철수', 10] },
      { key: 'r2', value: ['영희', 20] },
    ],
  }];

  const back = decompileProject(project, [], { inline: true });
  assert.match(
    back.source,
    /^table 점수표:\n {2}columns "이름", "점수"\n {2}row "철수", 10\n {2}row "영희", 20\nend$/m,
  );
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(again.project!.tables[0].data, [['철수', '10'], ['영희', '20']]);
});

/** `row` or `column` in the value of `in <list> add|insert <value>` would read as table row/column syntax. */
test('리스트에 넣는 값이 row 라는 이름이어도 다시 읽힌다', () => {
  const project = minimalProject();
  project.variables = [
    { id: 'v1', name: 'row', variableType: 'variable', value: 0, visible: true, object: null },
    { id: 'v2', name: '줄들', variableType: 'list', array: [], visible: true, object: null },
  ];
  const object = (project.objects as RawEntity[])[0]!;
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: 'add_value_to_list',
      params: [{ type: 'get_variable', params: ['v1', null] }, 'v2', null],
      statements: [],
    },
    {
      type: 'insert_value_to_list',
      params: [
        { type: 'get_variable', params: ['v1', null] },
        'v2',
        { type: 'number', params: ['1'] },
        null,
      ],
      statements: [],
    },
  ]]);

  const back = decompileProject(project, [], { inline: true });
  assert.match(back.source, /in 줄들 add \(row\)/);
  assert.match(back.source, /in 줄들 insert \(row\) at 1/);
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
});

/**
 * Text boxes saved with an empty size carry `"NaNpx …"`. Left as-is, the font name becomes
 * `"NaNpx Nanum Gothic"` and the size defaults to 20, drawing text twice as large as Entry.
 */
test('읽을 수 없는 글꼴 크기는 캔버스가 실제로 그리는 글꼴로 되돌린다', () => {
  const project = minimalProject();
  project.objects = [{
    id: 'tx',
    name: '예측 결과',
    objectType: 'textBox',
    scene: 'scene1',
    text: '예측 결과: -',
    sprite: { pictures: [], sounds: [] },
    script: '[]',
    entity: {
      x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, direction: 90, visible: true,
      width: 49.27, height: 10, font: 'NaNpx Nanum Gothic', fontSize: null,
    },
  }];

  const back = decompileProject(project, []);
  const fragment = utf8(back.assets.find((a) => a.path.endsWith('.tess'))!.data);
  assert.match(fragment, /^font_size = 10$/m);
  assert.match(fragment, /^font = "sans-serif"$/m);
  assert.doesNotMatch(fragment, /NaNpx/);
});

/**
 * The translate block is a value block in Entry's AI group. After a round trip the slots stay, and
 * the module name goes to `aiUtilizeBlocks`, not `expansionBlocks`, so Entry loads the block.
 */
test('번역 블록은 되돌렸다가 다시 컴파일해도 그대로다', () => {
  const source = `var 원문 = "hello"
var 결과 = ""
scene "s":
  object "o":
    when start do
      결과 = get_translated_string("en", 원문, "ko")
      결과 = check_language(원문)
    end
  end
end`;
  const compiled = compileProject(source, { path: 'main.tess' });
  assert.deepEqual(compiled.errors, [], compiled.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(compiled.project!.aiUtilizeBlocks, ['translate']);
  assert.deepEqual(compiled.project!.expansionBlocks, []);

  const back = decompileProject(compiled.project!, [], { inline: true });
  assert.deepEqual(back.warnings, []);
  assert.match(back.source, /결과 = get_translated_string\("en", 원문, "ko"\)/);
  assert.match(back.source, /결과 = check_language\(원문\)/);

  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(again.project!.aiUtilizeBlocks, ['translate']);
});

/** A dropdown slot only takes values from its list, like other expansion blocks. */
test('번역 블록의 언어 자리는 문자열로 적어야 한다', () => {
  const result = compileProject(
    'var 원문 = ""\nscene "s":\n  object "o":\n    when start do\n      say get_translated_string(원문, "hi", "ko")\n    end\n  end\nend',
    { path: 'main.tess' },
  );
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /목록에서 고르는 자리/);
});

/**
 * A flow block in a value slot runs in place, because Entry reads values before running a block
 * (`executor.breakLoop` / `continueLoop`). Both rewind to the loop enclosing the scope, and
 * `not` turns the return value false so the wait returns the scope; no branch is taken and the loop
 * continues in the same frame, i.e. `skip`, not `break`. Outside a loop there is nothing to rewind
 * and it waits forever.
 */
test('값 자리에 놓인 반복 중단도 이어 하기와 같은 skip 으로 옮긴다', () => {
  const project = minimalProject();
  const object = (project.objects as RawEntity[])[0]!;
  const trick = (type: string) => ({
    type: 'wait_until_true',
    params: [{ type: 'boolean_not', params: [null, { type, params: [null] }] }, null],
    statements: [],
  });
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: 'repeat_inf',
      params: [null],
      statements: [[trick('stop_repeat')]],
    },
    {
      type: 'repeat_inf',
      params: [null],
      statements: [[trick('continue_repeat')]],
    },
  ]]);

  const back = decompileProject(project, [], { inline: true });
  assert.deepEqual(back.warnings, [], back.warnings.join('\n'));
  assert.equal((back.source.match(/forever:\n\s+skip\n\s+end/g) ?? []).length, 2);
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
});

/** Broadcast-and-wait in a wait slot only broadcasts and passes on. */
test('기다리기 칸에 놓인 신호 보내고 기다리기는 send now 로 옮긴다', () => {
  const project = minimalProject();
  (project.messages as RawEntity[]).push({ id: 'm1', name: '동기화' });
  const object = (project.objects as RawEntity[])[0]!;
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: 'wait_until_true',
      params: [{ type: 'message_cast_wait', params: ['m1', null] }, null],
      statements: [],
    },
  ]]);

  const back = decompileProject(project, [], { inline: true });
  assert.deepEqual(back.warnings, [], back.warnings.join('\n'));
  assert.match(back.source, /when start do\n\s+send "동기화" now\n\s+end/);
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  const [, wait] = JSON.parse(String(again.project!.objects[0]!.script))[0];
  assert.equal(wait.type, 'wait_until_true');
  assert.equal(wait.params[0].type, 'message_cast_wait');
});

/** The same construct outside a loop. `skip` is only valid inside loops, so it is not used there. */
test('반복 밖에 놓인 값 자리 흐름 블록은 끝나지 않는 기다리기로 옮긴다', () => {
  const project = minimalProject();
  const object = (project.objects as RawEntity[])[0]!;
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: 'wait_until_true',
      params: [{
        type: 'boolean_not',
        params: [null, { type: 'stop_repeat', params: [null] }],
      }, null],
      statements: [],
    },
  ]]);

  const back = decompileProject(project, [], { inline: true });
  assert.deepEqual(back.warnings, [], back.warnings.join('\n'));
  assert.match(back.source, /when start do\n\s+wait false\n\s+end/);
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
});

/**
 * Maze lesson loop blocks may appear in ordinary works. They map to repeat forever; dropping them
 * would lose all movement inside.
 */
test('미로 수업의 반복 블록은 프레임을 쓰지 않는 무한 반복으로 옮긴다', () => {
  const project = minimalProject();
  const object = (project.objects as RawEntity[])[0]!;
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: 'ai_repeat_until_reach',
      params: [null],
      statements: [[{ type: 'move_y', params: [{ type: 'number', params: ['10'] }, null], statements: [] }]],
    },
  ]]);

  const back = decompileProject(project, [], { inline: true });
  assert.deepEqual(back.warnings, [], back.warnings.join('\n'));
  // `skip` at the end of the body marks "this iteration uses no frame".
  assert.match(back.source, /forever:\n\s+y \+= 10\n\s+skip\n\s+end/);
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));

  // Entry passes over an empty body, so no loop is written.
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    { type: 'ai_repeat_until_reach', params: [null], statements: [[]] },
  ]]);
  const bare = decompileProject(project, [], { inline: true });
  assert.doesNotMatch(bare.source, /forever:/);
});

/**
 * Variables and lists shown in Entry start with a box on stage. The declaration must carry that,
 * or the decompiled work needs a manual `show var`.
 */
test('보이기로 켜 둔 변수와 리스트는 선언에 그대로 남는다', () => {
  const project = minimalProject();
  project.variables = [
    { id: 'v1', name: '점수', variableType: 'variable', value: 3, visible: true, object: null },
    { id: 'v2', name: '숨김', variableType: 'variable', value: 0, visible: false, object: null },
    { id: 'v3', name: '기록', variableType: 'list', array: [{ data: 'a' }], visible: true, object: null },
    {
      id: 'v4', name: '배속', variableType: 'slide', value: 1,
      minValue: 1, maxValue: 5, visible: true, object: null,
    },
  ];

  const back = decompileProject(project, [], { inline: true });
  assert.match(back.source, /^var 점수 = 3 visible$/m);
  assert.match(back.source, /^var 숨김 = 0$/m, '꺼 둔 것에는 붙이지 않습니다');
  assert.match(back.source, /^list 기록 = \["a"\] visible$/m);
  assert.match(back.source, /^var 배속 = 1 from 1 to 5 visible$/m);

  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  const seen = again.project!.variables
    .filter((v: { name: string }) => ['점수', '숨김', '기록', '배속'].includes(v.name))
    .map((v: { name: string; visible: boolean }) => [v.name, v.visible]);
  assert.deepEqual(seen, [['점수', true], ['숨김', false], ['기록', true], ['배속', true]]);
});

/**
 * Tables holding only initial values (empty `data`, data only in `origin`) still produce rows;
 * Entry resets to `origin` on every stop, so that is what runs see.
 */
test('표는 origin 에만 자료가 있어도 줄을 그대로 옮긴다', () => {
  const project = minimalProject();
  project.tables = [{
    id: 'tb', name: '표', fields: ['A', 'B'],
    data: [],
    origin: [[0, 1], [2, 3]],
  }];

  const back = decompileProject(project, [], { inline: true });
  assert.match(back.source, /table 표:\n {2}columns "A", "B"\n {2}row 0, 1\n {2}row 2, 3\nend/);
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(again.project!.tables[0].data, [['0', '1'], ['2', '3']]);
});

/**
 * Matching the site layout needs box positions too. Readable source is cleaner without them (Entry
 * places unpositioned boxes itself), so the CLI omits them by default and the extension keeps them.
 */
test('변수 상자 자리는 positions 를 켰을 때만 적는다', () => {
  const project = minimalProject();
  project.variables = [
    { id: 'v1', name: '점수', variableType: 'variable', value: 0, visible: true, object: null, x: -120, y: 80 },
    { id: 'v2', name: '기록', variableType: 'list', array: [], visible: true, object: null, x: 40, y: -30 },
  ];

  const plain = decompileProject(project, [], { inline: true });
  assert.match(plain.source, /^var 점수 = 0 visible$/m, '기본은 자리를 적지 않습니다');
  assert.doesNotMatch(plain.source, / at /);

  const placed = decompileProject(project, [], { inline: true, positions: true });
  assert.match(placed.source, /^var 점수 = 0 visible at -120 80$/m);
  assert.match(placed.source, /^list 기록 = \[\] visible at 40 -30$/m);

  const again = compileProject(placed.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  const placedAt = again.project!.variables
    .filter((v: { name: string }) => ['점수', '기록'].includes(v.name))
    .map((v: { name: string; x: number; y: number }) => [v.name, v.x, v.y]);
  assert.deepEqual(placedAt, [['점수', -120, 80], ['기록', 40, -30]]);
});

/** The extension keeps the positions seen on the site. */
test('확장의 되돌리기는 자리를 적는다', () => {
  const source = fs.readFileSync(
    new URL('../packages/extension/src/page/tess-project.ts', import.meta.url),
    'utf-8',
  );
  assert.match(source, /positions: true,/);
});

/**
 * The table field dropdown (`get_table_fields`) shows names but holds a 1-based column number,
 * which must be preserved.
 */
test('표의 열 고르기 드롭다운은 열 번호로 옮긴다', () => {
  const project = minimalProject();
  project.tables = [{ id: 'tb', name: '점수표', fields: ['이름', '점수'], data: [['철수', 90]] }];
  const object = (project.objects as RawEntity[])[0]!;
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: 'dialog', params: [{
        type: 'get_value_from_table',
        params: ['tb', { type: 'number', params: ['1'] }, { type: 'get_table_fields', params: ['2'] }, null],
      }, 'speak', null],
      statements: [],
    },
  ]]);

  const back = decompileProject(project, [], { inline: true });
  assert.deepEqual(back.warnings, [], back.warnings.join('\n'));
  assert.match(back.source, /점수표\[1, 2\]/);
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
});

/**
 * Table charts live in Entry's `chart` and `테이블 차트 창 열기` picks one by number. They must be
 * decompiled or the window opens empty.
 */
test('표의 차트 정의는 되돌렸다가 다시 컴파일해도 그대로다', () => {
  const project = minimalProject();
  project.tables = [{
    id: 'tb', name: '자료', fields: ['일자', '신규', '누적'],
    data: [['1/3', 1, 2]],
    chart: [
      { type: 'line', title: '꺾은선 차트', xIndex: 0, yIndex: -1, categoryIndexes: [1, 2] },
      { type: 'pie', title: '원 차트', xIndex: 0, yIndex: 2, categoryIndexes: [] },
    ],
  }];

  const back = decompileProject(project, [], { inline: true });
  assert.deepEqual(back.warnings, [], back.warnings.join('\n'));
  // Entry counts columns from 0, Tess from 1.
  assert.match(back.source, /^ {2}chart line "꺾은선 차트" x 1 series 2, 3$/m);
  assert.match(back.source, /^ {2}chart pie "원 차트" x 1 y 3$/m);

  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(again.project!.tables[0].chart, [
    { type: 'line', title: '꺾은선 차트', xIndex: 0, yIndex: -1, categoryIndexes: [1, 2] },
    { type: 'pie', title: '원 차트', xIndex: 0, yIndex: 2, categoryIndexes: [] },
  ]);
});

test('차트 종류와 열 번호는 있는 것만 받는다', () => {
  const table = (chart: string) => `table 자료:\n  columns "A", "B"\n  row 1, 2\n  ${chart}\nend`;
  const kind = compileProject(table('chart donut x 1 y 2'), { path: 'main.tess' });
  assert.equal(kind.ok, false);
  assert.match(kind.errors[0].message, /차트는 없습니다/);

  const column = compileProject(table('chart bar x 1 series 5'), { path: 'main.tess' });
  assert.equal(column.ok, false);
  assert.match(column.errors[0].message, /5번째 열이 없습니다/);
});

test('테이블 선언은 엔트리 project.tables 항목이 된다', () => {
  const { project, errors } = compileProject(
    'table 점수표 as "점수 표":\n  columns "이름", "점수"\n  row "철수", 10\n  row "영희", 20\nend',
    { path: 'main.tess' },
  );
  assert.deepEqual(errors, []);
  assert.equal(project!.tables.length, 1);
  const [table] = project!.tables;
  assert.equal(table.name, '점수 표');
  assert.deepEqual(table.fields, ['이름', '점수']);
  assert.deepEqual(table.data, [['철수', '10'], ['영희', '20']]);
});

test('테이블 줄의 칸 수가 열 개수와 다르면 에러다', () => {
  const result = compileProject(
    'table T:\n  columns "a", "b"\n  row 1\nend',
    { path: 'main.tess' },
  );
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /열 개수\(2\)와 같아야 합니다/);
});

/**
 * Restores functions whose parameter names collide with variable names.
 *
 * Entry function bodies refer to variables by id, so collisions are harmless there, but Tess resolves
 * names in a function as parameter -> function local -> object local -> global. A parameter named
 * after a label that equals a variable name would capture the body's references; an assignment would
 * then fail to compile and be dropped.
 */
function paramClashProject() {
  const param = (blockType: string, next: unknown) => ({
    type: 'function_field_string',
    params: [{ type: blockType, params: [null], statements: [] }, next],
    statements: [],
  });
  const labelField = (text: string, next: unknown) => ({
    type: 'function_field_label',
    params: [text, next],
    statements: [],
  });

  const create = {
    type: 'function_create',
    params: [
      labelField('걷기', param('stringParam_aaaa', labelField('넉백횟수', param('stringParam_bbbb', null)))),
      null,
    ],
    // Store the parameter value in the global variable of the same name.
    statements: [[
      { type: 'set_variable', params: ['var1', { type: 'stringParam_bbbb', params: [null], statements: [] }, null], statements: [] },
    ]],
  };

  return {
    name: '이름 충돌 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [{ id: 'var1', name: '넉백횟수', variableType: 'variable', value: 0, visible: false, x: 0, y: 0 }],
    messages: [],
    functions: [{ id: 'fn01', type: 'normal', localVariables: [], useLocalVariables: false, content: JSON.stringify([[create]]) }],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'pic1',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: {
        pictures: [{ id: 'pic1', name: '기본', fileurl: null, dimension: { width: 1, height: 1 } }],
        sounds: [],
      },
      script: JSON.stringify([[
        { type: 'when_run_button_click', params: [null], statements: [] },
        { type: 'func_fn01', params: [{ type: 'number', params: ['1'] }, { type: 'number', params: ['3'] }, null], statements: [] },
      ]]),
    }],
  } as unknown as RawEntity;
}

test('변수와 이름이 겹치는 라벨은 매개변수 이름으로 그대로 쓰지 않는다', () => {
  const result = decompileProject(paramClashProject(), []);

  // The parameter does not shadow the variable, so the body assigns the global.
  assert.match(result.source, /^function 걷기\(a, (?!넉백횟수\))[\p{L}\p{N}_]+\):$/mu);
  assert.match(result.source, /^ {2}넉백횟수 = [\p{L}\p{N}_]+$/mu);
  assert.doesNotMatch(result.source, /^ {2}넉백횟수 = 넉백횟수$/m);
});

test('이름이 겹쳐도 되돌린 함수는 다시 컴파일되어 전역 변수에 값을 넣는다', () => {
  const result = decompileProject(paramClashProject(), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-clash-'));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }

  const recompiled = compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));

  const body = JSON.parse(recompiled.project!.functions[0].content)[0][0].statements[0];
  const write = body.find((block: any) => block.type === 'set_variable');
  assert.ok(write, '전역 변수 대입 블록이 남아 있어야 한다');
  const variable = recompiled.project!.variables.find((v: any) => v.name === '넉백횟수');
  assert.equal(write.params[0], variable!.id);
  assert.match(write.params[1].type, /^stringParam_/);
});

/** Checks that value blocks and properties produce the original values after recompiling the decompiled source. */
function valueProject(script: any[], extra: RawEntity = {}): RawEntity {
  return {
    name: '값 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: extra.variables ?? [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'pic1',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true, ...(extra.entity ?? {}) },
      sprite: {
        pictures: [{ id: 'pic1', name: '기본', fileurl: null, dimension: { width: 10, height: 10 } }],
        sounds: extra.sounds ?? [],
      },
      script: JSON.stringify([[
        { type: 'when_run_button_click', params: [null], statements: [] },
        ...script,
      ]]),
    }],
  } as unknown as RawEntity;
}

/** Recompiles the decompiled source (with fragments) and returns the first object's first thread. */
function recompiledThread(project: RawEntity) {
  const result = decompileProject(project, []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-value-'));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }
  const recompiled = compileProject(result.source, { path: mainFile, assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, [], recompiled.errors.map((e) => e.message).join('\n'));
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  return {
    source: fragment,
    warnings: result.warnings,
    blocks: JSON.parse(recompiled.project!.objects[0].script)[0] as any[],
    project: recompiled.project!,
  };
}

// The `color` in brush colour slots is the same primitive as the text box's `text_color` and must
// not become a placeholder string.
test('붓 색 고르기(color) 블록은 색상 리터럴로 되돌아온다', () => {
  const color = (hex: string) => ({ type: 'color', params: [hex], statements: [] });
  const { source, warnings, blocks } = recompiledThread(valueProject([
    { type: 'set_color', params: [color('#ffdc69'), null], statements: [] },
    { type: 'set_fill_color', params: [color('#616161'), null], statements: [] },
  ]));

  assert.deepEqual(warnings, []);
  assert.match(source, /^ {2}draw_color = #ffdc69$/m);
  assert.match(source, /^ {2}fill_color = #616161$/m);
  assert.equal(blocks.find((b) => b.type === 'set_color').params[0], '#ffdc69');
  assert.equal(blocks.find((b) => b.type === 'set_fill_color').params[0], '#616161');
});

// Mapping char_at to slice(text, i, i) would evaluate the index twice; random numbers in it would
// pick the wrong character.
test('변수의 글자 하나 읽기는 이름[번호] 로 되돌려 자리 번호를 한 번만 계산한다', () => {
  const project = valueProject([
    {
      type: 'set_variable',
      params: ['v1', {
        type: 'char_at',
        params: [null, { type: 'get_variable', params: ['v1', null] }, null,
          { type: 'calc_rand', params: [null, { type: 'number', params: ['1'] }, null, { type: 'number', params: ['5'] }, null] }, null],
      }, null],
      statements: [],
    },
  ], { variables: [{ id: 'v1', name: '글자', variableType: 'variable', value: 0, visible: false, x: 0, y: 0 }] } as RawEntity);

  const { source, warnings, blocks } = recompiledThread(project);
  assert.deepEqual(warnings, []);
  assert.match(source, /^ {2}글자 = 글자\[random\(1, 5\)\]$/m);
  const value = blocks.find((b) => b.type === 'set_variable').params[1];
  assert.equal(value.type, 'char_at');
  assert.equal(value.params[3].type, 'calc_rand');
});

/**
 * Entry's fractional part (unnatural) has no Tess function. The replacement must use **subtraction**:
 * Entry computes `BigNumber(x).minus(floor(x))` in decimal, so 49.1 yields exactly 0.1, whereas
 * the modulo (`%`) block stays binary floating point and yields 0.09999999999999787.
 */
test('소수점 부분(unnatural) 은 10진으로 빼는 계산으로 되돌아온다', () => {
  const { source, warnings, blocks } = recompiledThread(valueProject([
    {
      type: 'move_x',
      params: [{ type: 'calc_operation', params: [null, { type: 'number', params: ['-1.3'] }, null, 'unnatural'] }, null],
      statements: [],
    },
  ]));

  assert.deepEqual(warnings, []);
  assert.match(source, /^ {2}x \+= \(abs\(-1\.3\) - floor\(abs\(-1\.3\)\)\)$/m);
  const value = blocks.find((b) => b.type === 'move_x').params[0];
  /** The decimal block is `calc_basic` subtraction (not the modulo block). */
  assert.equal(value.type, 'calc_basic');
  assert.equal(value.params[1], 'MINUS');
  assert.equal(value.params[0].params[3], 'abs');
  assert.equal(value.params[2].params[3], 'floor');
});

// Entry's calc_operation strips the operator name after the first `_`, so asin and asin_radian
// compute the same thing. The first three missing from the table map there too.
test('역삼각함수의 도 단위 이름도 자리표시자 없이 되돌아온다', () => {
  for (const [entryName, tessName] of [['asin', 'asin'], ['acos', 'acos'], ['atan', 'atan']]) {
    const { source, warnings } = recompiledThread(valueProject([
      {
        type: 'move_x',
        params: [{ type: 'calc_operation', params: [null, { type: 'number', params: ['0.5'] }, null, entryName] }, null],
        statements: [],
      },
    ]));
    assert.deepEqual(warnings, [], entryName);
    assert.match(source, new RegExp(`^ {2}x \\+= ${tessName}\\(0\\.5\\)$`, 'm'));
  }
});

// Every key in Entry's key list (extern/util/static.js keyInputList) must decompile. Without a name
// the condition becomes a placeholder and a when header comments out the whole thread.
test('엔트리 키 목록의 모든 키 코드가 그대로 되돌아온다', () => {
  const codes = [8, 9, 13, 16, 17, 18, 27, 32, 37, 38, 39, 40, 48, 57, 65, 90,
    186, 187, 188, 189, 190, 191, 192, 219, 220, 221, 222];
  const project = valueProject([]);
  project.objects[0].script = JSON.stringify(codes.map((code) => [
    { type: 'when_some_key_pressed', params: [null, String(code)], statements: [] },
    {
      type: '_if',
      params: [{ type: 'is_press_some_key', params: [String(code), null], statements: [] }, null],
      statements: [[{ type: 'move_x', params: [{ type: 'number', params: ['1'] }, null], statements: [] }]],
    },
  ]));

  const { warnings, project: recompiled } = recompiledThread(project);
  assert.deepEqual(warnings, []);

  const threads = JSON.parse(recompiled.objects[0].script);
  assert.deepEqual(threads.map((t: any[]) => Number(t[0].params[1])), codes);
  assert.deepEqual(
    threads.map((t: any[]) => Number(t[1].params[0].params[0])),
    codes,
    '판단 블록의 키 코드도 그대로여야 한다',
  );
});

// Entry stores size as a scale, Tess as a percentage. Rounding the percentage to an integer would
// shrink a 51.3% object to 51%.
test('배율은 퍼센트 소수점을 버리지 않고 되돌아온다', () => {
  const project = valueProject([], { entity: { scaleX: 0.513, scaleY: 1.564 } } as RawEntity);
  const { source, project: recompiled } = recompiledThread(project);

  assert.match(source, /^scale_x = 51\.3$/m);
  assert.match(source, /^scale_y = 156\.4$/m);
  assert.equal(recompiled.objects[0].entity.scaleX, 0.513);
  assert.equal(recompiled.objects[0].entity.scaleY, 1.564);
});

// Image sizes are measured exactly by the compiler, but sound durations are estimated from the mp3
// header and differ from Entry's by ~0.1s. The duration is how long "play and wait" waits, and 0
// makes Entry skip loading the sound.
test('소리 길이는 원본 값을 늘 적는다', () => {
  const project = valueProject([], {
    sounds: [{ id: 'snd1', name: '짖는 소리', fileurl: null, ext: '.mp3', duration: 1.3 }],
  } as RawEntity);
  const { source, project: recompiled } = recompiledThread(project);

  assert.match(source, /^sound 짖는_소리 ".*\.mp3" for 1\.3 as "짖는 소리"$/m);
  assert.equal(recompiled.objects[0].sprite.sounds[0].duration, 1.3);
});

/**
 * Checks decompiling blocks that point at costume/sound ids missing from the work.
 *
 * Entry matches such slots by id -> name -> index, so the value is kept and reported as a notice,
 * not a warning.
 */
function danglingResourceProject(): RawEntity {
  return {
    name: '없는 자원 테스트',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: 'pic1',
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: {
        pictures: [{ id: 'pic1', name: '기본', fileurl: null, dimension: { width: 10, height: 10 } }],
        sounds: [],
      },
      script: JSON.stringify([[
        { type: 'when_run_button_click', params: [null], statements: [] },
        {
          type: 'change_to_some_shape',
          params: [{ type: 'get_pictures', params: ['지워진모양'] }, null],
          statements: [],
        },
      ]]),
    }],
  } as RawEntity;
}

test('작품에 없는 모양 id 는 그대로 남기고 주의로 알린다', () => {
  const result = decompileProject(danglingResourceProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^ {2}costume = "지워진모양"$/m);
  assert.deepEqual(result.warnings, []);
  assert.match(result.notices[0]!, /모양 id '지워진모양' 가 작품에 없어 그대로 남겼습니다/);
});

test('되돌리기의 strict 는 주의를 경고로 올린다', () => {
  const loose = decompileProject(danglingResourceProject(), []);
  const strict = decompileProject(danglingResourceProject(), [], { strict: true });

  assert.deepEqual(strict.notices, []);
  assert.deepEqual(strict.warnings, loose.notices);
});


/**
 * Work with two loop flow controls. `continue_repeat` moves to the next iteration as-is, and
 * `not(continue_repeat)` in a condition moves on without yielding a frame.
 */
function loopFlowProject(): RawEntity {
  return {
    name: '흐름 제어',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: null,
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [], sounds: [] },
      script: JSON.stringify([[
        { type: 'when_run_button_click', params: [null], statements: [] },
        {
          type: 'repeat_inf',
          params: [null, null],
          statements: [[
            { type: 'continue_repeat', params: [null], statements: [] },
            {
              type: 'wait_until_true',
              params: [{
                type: 'boolean_not',
                params: [null, { type: 'continue_repeat', params: [null], statements: [] }, null],
              }, null],
              statements: [],
            },
          ]],
        },
      ]]),
    }],
  } as RawEntity;
}

test("'이번 반복 건너뛰기' 는 continue 로, 판단 자리에 넣은 트릭은 skip 으로 되돌린다", () => {
  const result = decompileProject(loopFlowProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^ {4}continue$/m);
  assert.match(fragment, /^ {4}skip$/m);
  assert.doesNotMatch(fragment, /decompile: continue_repeat/);
  assert.deepEqual(result.warnings, []);
});

test('되돌린 continue · skip 은 원래 블록 모양 그대로 다시 컴파일된다', () => {
  const result = decompileProject(loopFlowProject(), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-flow-'));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }

  const recompiled = compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, []);
  const types = JSON.stringify(JSON.parse(recompiled.project!.objects[0]!.script))
    .match(/"type":"[a-z_]+"/g);
  assert.deepEqual(types, [
    '"type":"when_run_button_click"',
    '"type":"repeat_inf"',
    '"type":"continue_repeat"',
    '"type":"wait_until_true"',
    '"type":"boolean_not"',
    '"type":"continue_repeat"',
  ]);
});

/** Work with a single `calc_operation`; `op` is the operator name. */
function calcOperationProject(op: string): RawEntity {
  return {
    name: '계산',
    speed: 60,
    scenes: [{ id: 'sc1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'sc1',
      rotateMethod: 'free',
      selectedPictureId: null,
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [], sounds: [] },
      script: JSON.stringify([[
        { type: 'when_run_button_click', params: [null], statements: [] },
        {
          type: 'dialog_time',
          params: [
            {
              type: 'calc_operation',
              params: [null, { type: 'number', params: ['5'] }, null, op],
            },
            { type: 'number', params: ['1'] },
            'hide',
            null,
          ],
          statements: [],
        },
      ]]),
    }],
  } as RawEntity;
}

test('calc_operation 은 어떤 연산자로도 옮길 수 있다 — 모르는 블록이 아니다', () => {
  const known = [
    'square', 'root', 'sin', 'cos', 'tan', 'asin_radian', 'acos_radian', 'atan_radian',
    'log', 'ln', 'unnatural', 'floor', 'ceil', 'round', 'factorial', 'abs',
  ];
  for (const op of known) {
    const result = decompileProject(calcOperationProject(op), []);
    assert.deepEqual(result.warnings, [], op);
    assert.doesNotMatch(result.source, /calc_operation/, op);
  }
});

test('엔트리가 모르는 연산자는 엔트리와 같이 round 로 읽는다', () => {
  // `block_calc.js` turns unknown operators into round and computes as usual.
  const result = decompileProject(calcOperationProject('없는연산'), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.match(fragment, /round\(5\)/);
  assert.deepEqual(result.warnings, []);
});

test('factorial 은 컴파일해서 되돌려도 그대로다', () => {
  const source = `scene "s":
  object "o":
    when start do
      say factorial(5) for 1
    end
  end
end`;
  const compiled = compileProject(source, { path: 'f.tess' });
  assert.deepEqual(compiled.errors, []);
  const blocks = JSON.stringify(JSON.parse(compiled.project!.objects[0]!.script as string));
  assert.match(blocks, /"type":"calc_operation","params":\[null,.*"factorial"/);
  const back = decompileProject(compiled.project as never, []);
  const fragment = utf8(back.assets.find((a) => a.path === 'objects/o.tess')!.data);
  assert.match(fragment, /say factorial\(5\) for 1/);
  assert.deepEqual(back.warnings, []);
});

/**
 * Work using `continue_repeat` in a hardware block's value slot to yield a frame. Inside a loop it
 * behaves like skip; outside a loop the block is never reached.
 */
function skipCarrierProject(inLoop: boolean): RawEntity {
  const carrier = {
    type: 'Talebot_Move',
    params: [
      { type: 'continue_repeat', params: [null], statements: [] },
      { type: 'continue_repeat', params: [null], statements: [] },
      null,
    ],
    statements: [],
  };
  const body = inLoop
    ? [{ type: 'repeat_inf', params: [null, null], statements: [[carrier]] }]
    : [carrier];
  return {
    name: '치트 블록',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: null,
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [], sounds: [] },
      script: JSON.stringify([[
        { type: 'when_run_button_click', params: [null], statements: [] },
        ...body,
      ]]),
    }],
  } as RawEntity;
}

test('하드웨어 블록으로 만든 반복 건너뛰기 치트는 조용히 skip 으로 되돌린다', () => {
  const result = decompileProject(skipCarrierProject(true), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^ {4}skip$/m);
  assert.doesNotMatch(fragment, /Talebot_Move/);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.notices, []);
});

test('반복문 밖의 같은 치트는 아무것도 남기지 않는다', () => {
  const result = decompileProject(skipCarrierProject(false), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.doesNotMatch(fragment, /skip/);
  assert.doesNotMatch(fragment, /Talebot_Move/);
  assert.deepEqual(result.warnings, []);
});

/**
 * The wrapper need not be a hardware block: any block with a value slot can carry it (sound, say,
 * timed move). Numbers the editor put in neighbouring slots do not make it a different construct,
 * so the wrapper must not remain because of them.
 */
test('되돌리기도 아는 블록에 실린 치트를 같이 읽는다', () => {
  const carriers: Array<[string, unknown[]]> = [
    ['sound_something_wait_with_block', []],
    ['sound_something_second_wait_with_block', [{ type: 'number', params: ['0'] }]],
    ['dialog_time', [{ type: 'number', params: ['0'] }, 'speak']],
    ['locate_xy_time', [{ type: 'number', params: ['0'] }, { type: 'number', params: ['0'] }]],
    ['wait_second', []],
  ];
  for (const [type, rest] of carriers) {
    const project = minimalProject();
    const object = (project.objects as RawEntity[])[0]!;
    object.script = JSON.stringify([[
      { type: 'when_run_button_click', params: [null], statements: [] },
      {
        type: 'repeat_inf',
        params: [null],
        statements: [[{
          type,
          params: [{ type: 'continue_repeat', params: [null] }, ...rest, null],
          statements: [],
        }]],
      },
    ]]);

    const back = decompileProject(project, [], { inline: true });
    assert.deepEqual(back.warnings, [], `${type}: ${back.warnings.join('\n')}`);
    assert.match(back.source, /forever:\n\s+skip\n\s+end/, type);
    assert.doesNotMatch(back.source, new RegExp(type.replace(/_/g, '[_]')), type);
    const again = compileProject(back.source, { path: 'main.tess' });
    assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  }
});

/**
 * Another variant: a statement block put into a hardware block's value slot via
 * `function_field_string`. `Entry.Scope.run` runs `getParams()` before `schema.func`, so the
 * statement runs even though the outer block does nothing.
 */
function parkedStatementProject(): RawEntity {
  return {
    name: "값 자리에 끼운 문장",
    speed: 60,
    scenes: [{ id: "scene1", name: "장면 1" }],
    variables: [
      { id: "l1", name: "기록", variableType: "list", array: [], visible: false, object: null, x: 0, y: 0 },
    ],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: "obj1",
      name: "주인공",
      objectType: "sprite",
      scene: "scene1",
      rotateMethod: "free",
      selectedPictureId: null,
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [], sounds: [] },
      script: JSON.stringify([[
        { type: "when_run_button_click", params: [null], statements: [] },
        {
          type: "whalesbot_eagle_1001_rise",
          params: [{
            type: "function_field_string",
            params: [
              { type: "add_value_to_list", params: [{ type: "number", params: ["1"] }, "l1", null], statements: [] },
              null,
            ],
            statements: [],
          }],
          statements: [],
        },
      ]]),
    }],
  } as RawEntity;
}

test("값 자리에 끼워 둔 문장은 바깥 블록을 못 옮겨도 do(...) 로 살아남는다", () => {
  const result = decompileProject(parkedStatementProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === "objects/주인공.tess")!.data);

  // The carrier holds only the parked statement, so it reads as `do(...)`.
  assert.match(fragment, /^\s+do\(in 기록 add 1\)$/m);
  assert.deepEqual([...result.warnings], []);
  assert.ok(
    result.notices.some((notice) => notice.includes("whalesbot_eagle_1001_rise")),
    result.notices.join("\n"),
  );
});

/** Work with block stacks attached to no event, which never run. */
function unattachedProject(): RawEntity {
  return {
    name: '떼어 놓은 블록',
    speed: 60,
    scenes: [{ id: 'scene1', name: '장면 1' }],
    variables: [],
    messages: [],
    functions: [],
    aiUtilizeBlocks: [],
    objects: [{
      id: 'obj1',
      name: '주인공',
      objectType: 'sprite',
      scene: 'scene1',
      rotateMethod: 'free',
      selectedPictureId: null,
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [], sounds: [] },
      script: JSON.stringify([
        [{ type: 'when_run_button_click', params: [null], statements: [] }],
        [{
          type: 'move_direction',
          params: [{ type: 'number', params: ['10'] }, null],
          statements: [],
        }],
      ]),
    }],
  } as RawEntity;
}

test('연결되지 않은 블록을 주석으로 남기는 것은 아무것도 알리지 않는다', () => {
  const result = decompileProject(unattachedProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^# forward 10$/m);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.notices, []);
});

test('워크스페이스에 떨어져 있던 블록은 옮기지 못했다고 알리지 않는다', () => {
  const project = unattachedProject();
  const object = (project as any).objects[0];
  object.script = JSON.stringify([
    [{ type: 'when_run_button_click', params: [null], statements: [] }],
    // A thread holding a lone value block: a leftover fragment, not code.
    [{ type: 'calc_rand', params: [null, { type: 'number', params: ['1'] }, null, { type: 'number', params: ['10'] }, null], statements: [] }],
  ]);

  const result = decompileProject(project, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.notices, []);
});

test('연결된 코드의 못 옮기는 블록은 그대로 알린다', () => {
  const project = unattachedProject();
  const object = (project as any).objects[0];
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    { type: '아직_없는_블록', params: [], statements: [] },
  ]]);

  const result = decompileProject(project, []);
  assert.match(result.warnings[0]!, /'아직_없는_블록' 은\(는\) 아직 옮길 수 없습니다/);
});

/** Free-standing memo. Memos attached to a block go into that block's `comment`. */
function loneCommentProject(): RawEntity {
  const project = unattachedProject();
  (project as any).objects[0].script = JSON.stringify([
    [{ type: 'when_run_button_click', params: [null], statements: [] }],
    { ...COMMENT_BLOCK, value: '메모 첫 줄\n메모 둘째 줄' },
    { ...COMMENT_BLOCK, id: 'cmt2', value: '   ' },
  ].map((thread) => (Array.isArray(thread) ? thread : [thread])));
  return project;
}

const COMMENT_BLOCK = {
  id: 'cmt1', x: 0, y: 0, width: 160, height: 160, value: '',
  readOnly: false, visible: true, display: true, movable: true,
  isOpened: true, deletable: 1, type: 'comment',
};

test('떠 있는 메모(comment)는 블록이 아니라 주석으로 되돌린다', () => {
  const result = decompileProject(loneCommentProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  assert.match(fragment, /^# 메모 첫 줄$/m);
  assert.match(fragment, /^# 메모 둘째 줄$/m);
  // Empty memos have nothing to keep.
  assert.doesNotMatch(fragment, /지원하지 않는 블록/);
  assert.doesNotMatch(fragment, /^#\s*$/m);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.notices, []);
});


/** Work with memos attached to blocks (`block.comment`). */
function attachedCommentProject(): RawEntity {
  const note = (value: string) => ({
    x: 0, y: 0, width: 160, height: 100, value, readOnly: false, visible: true,
    display: true, movable: true, isOpened: true, deletable: 1, type: 'comment',
  });
  const project = unattachedProject();
  (project as any).objects[0].script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [], comment: note('시작할 때') },
    {
      type: 'move_direction',
      params: [{ type: 'number', params: ['10'] }, null],
      statements: [],
      comment: note('앞으로\n두 줄짜리 메모'),
    },
    { type: 'bounce_wall', params: [null], statements: [], comment: note('   ') },
  ]]);
  return project;
}

test('블록에 붙은 메모는 그 문장 위의 주석으로 되돌아온다', () => {
  const result = decompileProject(attachedCommentProject(), []);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);

  // Memos on events are held by the hat block, so they appear above the when line.
  assert.match(fragment, /^# 시작할 때\nwhen start do$/m);
  assert.match(fragment, /^ {2}# 앞으로\n {2}# 두 줄짜리 메모\n {2}forward 10$/m);
  // Empty memos have nothing to keep.
  assert.doesNotMatch(fragment, /^\s*#\s*$/m);
  assert.deepEqual(result.warnings, []);
});

test('되돌린 주석은 다시 컴파일하면 같은 블록에 붙는다', () => {
  const result = decompileProject(attachedCommentProject(), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-decompile-note-'));
  const mainFile = path.join(dir, 'main.tess');
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(dir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }

  const recompiled = compileProject(fs.readFileSync(mainFile, 'utf-8'), { path: mainFile, assetDirs: [dir] });
  assert.deepEqual(recompiled.errors, []);
  const [hat, move] = JSON.parse(recompiled.project!.objects[0]!.script)[0];
  assert.equal(hat.type, 'when_run_button_click');
  assert.equal(hat.comment.value, '시작할 때');
  assert.equal(move.type, 'move_direction');
  assert.equal(move.comment.value, '앞으로\n두 줄짜리 메모');
});

test('함수 정의에 붙은 메모도 되돌아온다', () => {
  const project = unattachedProject();
  (project as any).functions = [{
    id: 'fn1',
    content: JSON.stringify([[{
      type: 'function_create',
      params: [{ type: 'function_field_label', params: ['인사'] }, null],
      statements: [[]],
      comment: {
        x: 0, y: 0, width: 160, height: 100, value: '쓰는 법: 인사()', readOnly: false,
        visible: true, display: true, movable: true, isOpened: true, deletable: 1, type: 'comment',
      },
    }]]),
  }];

  const result = decompileProject(project, []);
  assert.match(result.source, /^# 쓰는 법: 인사\(\)\nfunction 인사\(\):$/m);
});

test('팔레트에서 내려간 boolean_and · boolean_or 는 and · or 로 되돌아온다', () => {
  const bool = (value: boolean) => ({ type: value ? 'True' : 'False', params: [], statements: [] });
  const project = unattachedProject();
  project.objects![0]!.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: '_if',
      params: [{ type: 'boolean_and', params: [bool(true), null, bool(false)], statements: [] }, null],
      statements: [[{ type: 'move_direction', params: [{ type: 'number', params: ['10'] }, null], statements: [] }]],
    },
    {
      type: '_if',
      params: [{ type: 'boolean_or', params: [bool(true), null, bool(false)], statements: [] }, null],
      statements: [[{ type: 'move_direction', params: [{ type: 'number', params: ['20'] }, null], statements: [] }]],
    },
  ]]);

  const result = decompileProject(project, []);
  const fragment = utf8(result.assets
    .find((asset) => asset.path === 'objects/주인공.tess')!.data);
  assert.match(fragment, /if \(true and false\):/);
  assert.match(fragment, /if \(true or false\):/);
  // A block that cannot be moved across becomes a truthy placeholder string, so
  // the condition would have been taken every time.
  assert.doesNotMatch(fragment, /\[decompile/);
  assert.deepEqual([...result.warnings], []);
});

test('함수 정의 다음에 이어 붙은 본문도 되돌린다 (playentry 작품 형태)', () => {
  const define = {
    id: 'd', type: 'function_create',
    params: [{ id: 'l', type: 'function_field_label', params: ['짓기', null] }, null],
  };
  const body = { id: 'b', type: 'move_direction', params: [{ type: 'number', params: ['10'] }, null] };

  // The shape playentry hands over: the body follows the define in its stack.
  const flat = unattachedProject();
  (flat as any).functions = [{ id: 'fn1', content: JSON.stringify([[define, body]]) }];
  assert.match(decompileProject(flat, []).source, /^function 짓기\(\):\n {2}forward 10\nend$/m);

  // And the shape a `.ent` save writes: the body nested in the statement slot.
  const nested = unattachedProject();
  (nested as any).functions = [{
    id: 'fn1',
    content: JSON.stringify([[{ ...define, statements: [[body]] }]]),
  }];
  assert.match(decompileProject(nested, []).source, /^function 짓기\(\):\n {2}forward 10\nend$/m);
});

/**
 * Sound blocks in a value slot decompile to 1.
 *
 * Entry reads value slots before the block, so a sound block there actually runs; once the sound is
 * released `AudioBufferSourceNode.start` throws and the assignment is skipped. Works use this to
 * check whether sounds finished loading. tessvm starts a work only after all sounds load, so the
 * answer is always 'loaded'.
 */
test('값 자리에 놓인 소리 블록은 1 로 되돌린다', () => {
  const project = minimalProject(1);
  const probe = {
    type: 'set_variable',
    params: [
      'v1',
      {
        type: 'sound_something_second_with_block',
        params: [
          { type: 'get_sounds', params: ['s1'] },
          { type: 'text', params: ['Infinity'] },
          null,
        ],
      },
      null,
    ],
    statements: [],
  };
  project.variables = [{ id: 'v1', name: '로딩됨', variableType: 'variable', value: 0 }] as never;
  (project.objects as never[])[0] = {
    ...(project.objects as Record<string, unknown>[])[0],
    script: JSON.stringify([[{ type: 'when_run_button_click', params: [null], statements: [] }, probe]]),
  } as never;

  const result = decompileProject(project, [], { inline: true });
  assert.match(result.source, /로딩됨 = 1/, '자리표시자가 아니라 1 이 들어갑니다');
  assert.equal(
    result.warnings.some((warning) => warning.includes('sound_something_second_with_block')),
    false,
    '옮기지 못한 블록으로 세지 않습니다',
  );
  // The decompiled source compiles again.
  assert.ok(compileProject(result.source, { path: 'main.tess' }).project);
});

/** `작품 정지하기` stops the runner, unlike `stop all`. */
test('stop_run 은 stop project 로 되돌아가고 다시 그 블록이 된다', () => {
  const project = minimalProject(1);
  (project.objects as never[])[0] = {
    ...(project.objects as Record<string, unknown>[])[0],
    script: JSON.stringify([
      [{ type: 'when_run_button_click', params: [null], statements: [] },
       { type: 'stop_run', params: [null], statements: [] }],
    ]),
  } as never;

  const result = decompileProject(project, [], { inline: true });
  assert.match(result.source, /stop project/);
  assert.equal(result.warnings.length, 0, JSON.stringify(result.warnings));

  const again = compileProject(result.source, { path: 'main.tess' });
  assert.ok(again.project, again.errors[0]?.message);
  assert.match(JSON.stringify(again.project), /stop_run/);
});

/**
 * Works produced by merge tools copy functions wholesale, **keeping parameter block types and local
 * variable ids.** Entry looks them up in the running function's own `register.paramMap` and
 * `executor.localVariables`, so a dozen copies still work. Keeping one mapping per work would let
 * the last function win and leave the others' parameters empty.
 */
test('여러 함수가 같은 매개변수·지역변수 id 를 가져도 각자 자기 것으로 읽는다', () => {
  const project = minimalProject() as unknown as Record<string, unknown>;
  const header = (label: string) => ({
    type: 'function_field_label',
    params: [label, { type: 'function_field_string', params: [{ type: 'stringParam_same', params: [] }] }],
  });
  // Both carry the same parameter block type and the same local id.
  const copy = (id: string, label: string) => ({
    id,
    localVariables: [{ id: 'same_local', name: 'n', value: 0 }],
    content: JSON.stringify([[
      {
        type: 'function_create_value',
        params: [header(label), null, null, { type: 'get_func_variable', params: ['same_local', null] }],
        statements: [[
          { type: 'set_func_variable', params: ['same_local', { type: 'stringParam_same', params: [] }, null], statements: [] },
        ]],
      },
    ]]),
  });
  project.functions = [copy('aaaa', 'first'), copy('bbbb', 'second')];

  const result = decompileProject(project as unknown as RawEntity, []);
  for (const label of ['first', 'second']) {
    const body = result.source.slice(result.source.indexOf(`function ${label}(`));
    const upToEnd = body.slice(0, body.indexOf('\nend'));
    assert.match(upToEnd, /n = a/, `${label}: 자기 매개변수를 읽습니다`);
    assert.match(upToEnd, /return n/, `${label}: 자기 지역변수를 읽습니다`);
  }
  const compiled = compileProject(result.source, { path: 'main.tess' });
  assert.equal(
    compiled.errors.filter((error) => /선언되지 않은 이름/.test(error.message)).length,
    0,
    compiled.errors[0]?.message ?? '',
  );
});

/**
 * Works may hold keys missing from Entry's key list (hand-edited works, works from other tools).
 * Clearing an unknown key would **lose the event header** and leave the blocks below attached to
 * nothing, e.g. 45 (insert).
 */
test('엔트리 목록에 없는 키도 이름이나 번호로 되돌린다', () => {
  const project = minimalProject();
  const object = (project.objects as RawEntity[])[0]!;
  const move = (type: string) => ({
    type, params: [{ type: 'number', params: ['10'] }, null], statements: [],
  });
  object.script = JSON.stringify([
    [{ type: 'when_some_key_pressed', params: [null, '45'], statements: [] }, move('move_x')],
    [
      { type: 'when_run_button_click', params: [null], statements: [] },
      {
        type: '_if',
        params: [{ type: 'is_press_some_key', params: ['45', null] }, null],
        statements: [[move('move_y')]],
      },
    ],
    // Codes without a name stay numeric; the work survives intact.
    [{ type: 'when_some_key_pressed', params: [null, '145'], statements: [] }, move('move_x')],
  ]);

  const back = decompileProject(project, [], { inline: true });
  assert.deepEqual(back.warnings, [], back.warnings.join('\n'));
  assert.match(back.source, /when key "insert" do/);
  assert.match(back.source, /if key_down\("insert"\):/);
  assert.match(back.source, /when key "145" do/);

  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  const script = JSON.parse(
    String(((again.project as unknown as RawEntity).objects as RawEntity[])[0]!.script),
  ) as RawEntity[][];
  const codes = script.map((stack) => String((stack[0]!.params as unknown[])[1] ?? '')).sort();
  assert.deepEqual(codes, ['', '145', '45'], '키 코드가 그대로 돌아옵니다');
});

/**
 * Names equal to a statement keyword are read as that statement: `move(a, b)` reads as `move X Y`
 * and breaks at the comma. Using such names unchanged would make **the whole work fail to compile**,
 * so they are renamed.
 */
test('문장을 여는 낱말과 같은 함수·변수 이름은 비껴 간다', () => {
  const project = minimalProject();
  const object = (project.objects as RawEntity[])[0]!;
  project.functions = [{
    id: 'fn1',
    type: 'normal',
    content: JSON.stringify([[{
      type: 'function_create',
      params: [{ type: 'function_field_label', params: ['move', null] }, null],
      statements: [[]],
    }]]),
  }];
  project.variables = [
    { id: 'v1', name: 'repeat', variableType: 'variable', value: 0, visible: false, object: null },
  ];
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    { type: 'func_fn1', params: [null], statements: [] },
    { type: 'set_variable', params: ['v1', { type: 'number', params: ['1'] }, null], statements: [] },
  ]]);

  const back = decompileProject(project, [], { inline: true });
  assert.match(back.source, /function move_\(\)/);
  assert.match(back.source, /^\s+move_\(\)$/m);
  // The Entry name stays in `as`; only the decompiled identifier is renamed.
  assert.match(back.source, /var repeat_ as "repeat" = 0/);
  // Without renaming, compilation fails here.
  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
});

/**
 * Colours are strings Entry passes straight to the canvas, so works contain `#RRGGBBAA` too
 * (`글씨색을 #00000050 로 바꾸기`). Dropping alpha would turn intended translucency opaque.
 */
test('알파가 붙은 색도 알파째로 오간다', () => {
  const project = minimalProject();
  const object = (project.objects as RawEntity[])[1]!; // text box
  object.script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    { type: 'text_change_font_color', params: ['#00000050', null], statements: [] },
  ]]);

  const back = decompileProject(project, [], { inline: true });
  assert.match(back.source, /font_color = #00000050/);

  const again = compileProject(back.source, { path: 'main.tess' });
  assert.deepEqual(again.errors, [], again.errors.map((e) => e.message).join('\n'));
  const script = JSON.parse(
    String(((again.project as unknown as RawEntity).objects as RawEntity[])
      .find((item) => item.objectType === 'textBox')!.script),
  ) as RawEntity[][];
  const color = (script[0]![1]!.params as unknown[])[0];
  assert.equal(color, '#00000050', '알파가 그대로 남습니다');
});

/**
 * `<image>` and `<text>` may appear anywhere in the file. Scanning only the head would miss a later
 * `<text>` and pick the vector; an svg loaded as an image cannot reach the page's web fonts, so text
 * would use a fallback font.
 */
test('앞머리 밖에 있는 <text> 도 찾아서 PNG 를 고른다', () => {
  const filler = '<path d="M0 0"></path>'.repeat(300); // exceeds 4096 bytes
  const late = `<svg viewBox="0 0 960 540">${filler}<text font-family="yg-jalnan">안녕</text></svg>`;
  assert.ok(late.indexOf('<text') > 4096, '<text> 가 앞머리 밖에 있어야 합니다');

  const result = decompileProject(svgPictureProject(), [
    { name: 'temp/aa/aa/image/aaaa.svg', data: Buffer.from(late) },
    { name: 'temp/aa/aa/image/aaaa.png', data: Buffer.from('글자가 그대로 담긴 그림') },
  ] as never);

  const images = result.assets.filter((a) => a.path.startsWith('assets/image/'));
  assert.deepEqual(images.map((a) => a.path), ['assets/image/주인공_배경.png']);
});

/** `<textPath>` is not a text tag, so it does not block the vector. */
test('<textPath> 는 <text> 로 치지 않는다', () => {
  const drawing = '<svg viewBox="0 0 960 540"><textPath href="#p">x</textPath></svg>';
  const result = decompileProject(svgPictureProject(), [
    { name: 'temp/aa/aa/image/aaaa.svg', data: Buffer.from(drawing) },
    { name: 'temp/aa/aa/image/aaaa.png', data: Buffer.from('png') },
  ] as never);

  // Costumes using the vector keep a png copy alongside (so the runner can choose).
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.match(fragment, /default costume 배경 "assets\/image\/주인공_배경\.svg"/);
});

/**
 * A one-pixel mismatch between the vector's own size and the drawn size is save-time rounding.
 * Images reframed by the editor differ by tens to hundreds of pixels, so rejecting one pixel would
 * wrongly drop good vectors to png.
 */
test('한 픽셀 어긋난 벡터는 같은 그림으로 보고 그대로 쓴다', () => {
  const project = svgPictureProject();
  project.objects[0].sprite.pictures[0].dimension = { width: 960, height: 540 };
  const near = [
    { name: 'temp/aa/aa/image/aaaa.svg', data: Buffer.from('<svg viewBox="0 0 960 539"></svg>') },
    { name: 'temp/aa/aa/image/aaaa.png', data: Buffer.from('png') },
  ] as never;
  const result = decompileProject(project, near);
  const fragment = utf8(result.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.match(fragment, /default costume 배경 "assets\/image\/주인공_배경\.svg"/);

  // Images reframed by the editor stay png.
  const reframed = [
    { name: 'temp/aa/aa/image/aaaa.svg', data: Buffer.from('<svg viewBox="0 0 1100 670"></svg>') },
    { name: 'temp/aa/aa/image/aaaa.png', data: Buffer.from('png') },
  ] as never;
  const far = decompileProject(svgPictureProject(), reframed);
  const other = utf8(far.assets.find((a) => a.path === 'objects/주인공.tess')!.data);
  assert.match(other, /default costume 배경 "assets\/image\/주인공_배경\.png"/);
});

// --- Large works -----------------------------------------------------------------

/** Project with one single-column table (rows may be very many). */
function tableProject(rows: number): RawEntity {
  const project = minimalProject(1);
  project.tables = [{
    id: 't1',
    name: '가중치',
    fields: ['값'],
    data: Array.from({ length: rows }, (_, index) => ({ key: `r${index}`, value: [String(index)] })),
    chart: [],
  }];
  return project;
}

test('행이 아주 많은 테이블도 스택을 넘치지 않고 되돌린다', () => {
  const result = decompileProject(tableProject(200_000), []);
  assert.equal(result.source.split('\n').filter((line) => line.startsWith('  row ')).length, 200_000);
});

test('tableRows: false 면 행을 소스 밖에 두고 restoreTableRows 가 컴파일 결과에 되돌린다', () => {
  const result = decompileProject(tableProject(3), [], { inline: true, tableRows: false });
  assert.doesNotMatch(result.source, /^\s*row /m);
  const compiled = compileProject(result.source, { path: 'main.tess' });
  assert.ok(compiled.project, compiled.errors.map((error) => error.message).join('\n'));
  restoreTableRows(compiled.project as never, result.tableRows);
  assert.deepEqual((compiled.project as unknown as { tables: Array<{ data: string[][] }> }).tables[0]!.data, [['0'], ['1'], ['2']]);
});

test('그림 오브젝트의 글상자 블록은 주석으로 남겨 컴파일을 막지 않는다', () => {
  const project = minimalProject(1);
  project.objects[0].script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    { type: 'text_write', params: [{ type: 'text', params: ['안녕'] }, null], statements: [] },
  ]]);
  const result = decompileProject(project, [], { inline: true });
  assert.doesNotMatch(result.source, /^\s*write /m);
  const compiled = compileProject(result.source, { path: 'main.tess' });
  assert.deepEqual(compiled.errors.map((error) => error.message), []);
});

test('is_type 블록을 type() == ... 으로 되돌린다', () => {
  const project = minimalProject(1);
  project.objects[0].script = JSON.stringify([[
    { type: 'when_run_button_click', params: [null], statements: [] },
    {
      type: '_if',
      params: [{ type: 'is_type', params: [{ type: 'text', params: ['hello'] }, null, 'en', null], statements: [] }, null],
      statements: [[{ type: 'move_direction', params: [{ type: 'number', params: ['10'] }, null], statements: [] }]],
    },
    {
      type: '_if',
      params: [{ type: 'is_type', params: [{ type: 'text', params: ['가나다'] }, null, 'ko', null], statements: [] }, null],
      statements: [[{ type: 'move_direction', params: [{ type: 'number', params: ['10'] }, null], statements: [] }]],
    },
    {
      type: '_if',
      params: [{ type: 'is_type', params: [{ type: 'number', params: ['10'] }, null, 'number', null], statements: [] }, null],
      statements: [[{ type: 'move_direction', params: [{ type: 'number', params: ['10'] }, null], statements: [] }]],
    },
  ]]);
  const result = decompileProject(project, [], { inline: true });
  assert.match(result.source, /if \(type\("hello"\) == "en"\):/);
  assert.match(result.source, /if \(type\("가나다"\) == "ko"\):/);
  assert.match(result.source, /if \(type\(10\) == "number"\):/);
  const compiled = compileProject(result.source, { path: 'main.tess' });
  assert.deepEqual(compiled.errors.map((error) => error.message), []);
});

test('옛 작품에만 남은 블록은 같은 일을 하는 지금 블록으로 읽는다', () => {
  const project = minimalProject();
  const n = (value: string) => ({ type: 'number', params: [value] });
  const stack = [
    { type: 'when_run_button_click', params: [null], statements: [] },
    { type: 'rotate_by_angle', params: [n('15'), null] },
    { type: 'see_angle', params: [n('90'), null] },
    { type: 'rotate_direction', params: [n('5'), null] },
    { type: 'set_object_order', params: ['obj1', null] },
    { type: 'set_effect_volume', params: ['opacity', n('20'), null] },
    { type: 'repeat_basic', params: [n('2'), null], statements: [[{ type: 'rotate_by_angle_dropdown', params: ['45', null] }]] },
  ];
  project.objects[0].script = JSON.stringify([stack]);
  const result = decompileProject(project, []);
  const fragments = result.assets.filter((asset) => asset.path.endsWith('.tess'));
  const body = fragments.map((asset) => new TextDecoder().decode(asset.data as Uint8Array)).join('\n');
  assert.match(body, /turn 15/);
  assert.match(body, /way = 90/);
  assert.match(body, /steer 5/);
  assert.match(body, /effect_alpha \+= \(0 - 20\)/, '불투명도를 올리면 투명도는 내려갑니다');
  assert.match(body, /turn 45/, '묶음 안의 블록도 바꿉니다');
  assert.ok(![...result.warnings].some((warning) => /set_object_order|rotate_by_angle/.test(String(warning))));
});
