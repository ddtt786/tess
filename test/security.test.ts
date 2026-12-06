/** Checks that untrusted works stay inside the runner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vmModule from 'node:vm';
import zlib from 'node:zlib';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileProject } from '@tess/compiler';
import { Codegen, Vm, serveVm } from '@tess/vm';
import { serveProject } from '@tess/player';
import { expansionTarget, papagoTarget } from '../packages/tessvm/src/node/server.ts';
import { decompileEnt, decompileProject } from '@tess/decompiler';
import { parse } from '@tess/parser';
import { tessComment, tessCommentLines, tessString, tessToken } from '../packages/decompiler/src/ident.ts';

/** Decoded text of a fragment file. */
const utf8 = (data: Uint8Array) => new TextDecoder('utf-8').decode(data);


/** A one-object work whose script is `blocks`. */
function work(blocks: unknown[], object: Record<string, unknown> = {}) {
  return {
    scenes: [{ id: 's', name: 's' }],
    variables: [],
    messages: [],
    functions: [],
    tables: [],
    objects: [
      {
        id: 'o',
        name: 'o',
        scene: 's',
        objectType: 'sprite',
        entity: { x: 0, y: 0 },
        sprite: { pictures: [], sounds: [] },
        script: JSON.stringify([blocks]),
        ...object,
      },
    ],
  };
}

const HAT = { id: 'a', type: 'when_run_button_click', params: [null], statements: [] };

/** Builds and runs the emitted program, and says whether the work got to run its own code. */
function runsOwnCode(blocks: unknown[]): boolean {
  const source = new Codegen(work(blocks) as never).compile().source;
  const flag = '__tessSecurityProbe';
  delete (globalThis as Record<string, unknown>)[flag];
  try {
    const made = new Function('R', source)({ ops: {}, cast: {} }) as {
      scripts?: Array<(entity: unknown, thread: unknown) => Iterator<unknown>>;
    };
    for (const script of made.scripts ?? []) {
      const step = script({ target: {} }, {});
      for (let i = 0; i < 4; i += 1) {
        if (step.next().done) break;
      }
    }
  } catch {
    // A program that fails to build cannot run either.
  }
  return flag in globalThis;
}

test('블록 이름은 만들어진 자바스크립트를 빠져나가지 못한다', () => {
  /** Unknown block types stay inert in the generated program. */
  const escapes = [
    "*/;globalThis.__tessSecurityProbe=1;/*",
    "func_*/;globalThis.__tessSecurityProbe=1;/*",
    "x*/\n;globalThis.__tessSecurityProbe=1;/*",
    "x\u2028;globalThis.__tessSecurityProbe=1;//",
    "open_table\n;globalThis.__tessSecurityProbe=1;//",
  ];
  for (const type of escapes) {
    assert.equal(
      runsOwnCode([HAT, { id: 'b', type, params: [], statements: [] }]),
      false,
      JSON.stringify(type),
    );
  }
});

test('빠져나가려는 이름이 있어도 나머지 블록은 그대로 돈다', () => {
  const source = new Codegen(
    work([HAT, { id: 'b', type: '*/;evil();/*', params: [], statements: [] }]) as never,
  ).compile().source;
  assert.doesNotThrow(() => new Function('R', source));
  assert.match(source, /\/\*[^*]*\*\//, '알 수 없는 블록은 여전히 주석으로 남습니다');
  assert.doesNotMatch(source, /evil\(\)/, '실행될 수 있는 형태로는 남지 않습니다');
});

/** Table keys that hit `Object.prototype` names stay inert. */
test('연산자 이름이 Object.prototype 의 것이어도 프로그램은 만들어진다', () => {
  for (const operator of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
    const compare = { id: 'c', type: 'boolean_basic_operator', params: [1, operator, 2] };
    const source = new Codegen(
      work([HAT, { id: 'b', type: '_if', params: [compare], statements: [[]] }]) as never,
    ).compile().source;
    assert.doesNotThrow(() => new Function('R', source), operator);
    assert.match(source, /C\.cmpEqual\(/, operator);
  }
});

test('햇 블록 이름이 Object.prototype 의 것이면 아무 스크립트도 되지 않는다', () => {
  for (const type of ['constructor', 'toString', '__proto__', 'valueOf']) {
    const program = new Codegen(
      work([{ id: 'a', type, params: [null, 'x'], statements: [] }]) as never,
    ).compile();
    assert.deepEqual(program.plans, [], type);
    assert.doesNotThrow(() => new Function('R', program.source), type);
  }
});

/** Values without a primitive form do not throw during compile. */
test('원시 값이 없는 값이 슬롯에 있어도 컴파일은 끝난다', () => {
  const hostile = { toString: 'x' };
  const blocks = [
    HAT,
    { id: 'b', type: 'set_variable', params: [hostile, hostile], statements: [] },
    { id: 'c', type: 'stop_object', params: [hostile], statements: [] },
    { id: 'd', type: 'text_write', params: [hostile], statements: [] },
    { id: 'e', type: 'wait_second', params: [hostile], statements: [] },
    { id: 'f', type: 'repeat_while_true', params: [null, hostile], statements: [[]] },
    { id: 'g', type: 'calc_basic', params: [1, hostile, 2], statements: [] },
  ];
  const source = new Codegen(work(blocks) as never).compile().source;
  assert.doesNotThrow(() => new Function('R', source));
});

/** Function-local variable names stay inert. */
test('함수 지역 변수의 이름이 글자가 아니어도 프로그램은 만들어진다', () => {
  const define = { id: 'd', type: 'function_create', params: [null], statements: [[]] };
  for (const id of [['a', 'b'], { a: 1 }, 12, null]) {
    const project = {
      ...work([HAT, { id: 'c', type: 'func_fid', params: [], statements: [] }]),
      functions: [{
        id: 'fid',
        type: 'normal',
        localVariables: [{ id, name: 'L', value: 1 }],
        content: JSON.stringify([[define]]),
      }],
    };
    const source = new Codegen(project as never).compile().source;
    assert.doesNotThrow(() => new Function('R', source), JSON.stringify(id));
  }
});

/** Flow blocks in value slots run in place; their carrier block does not. */
test('값 자리에 놓인 흐름 블록은 그 자리에서 반복을 다시 돌리거나 끝낸다', () => {
  const slot = (type: string) => ({
    id: 'w', type: 'wait_until_true',
    params: [{ id: 'n', type: 'boolean_not', params: [null, { id: 'f', type, params: [null] }] }, null],
    statements: [],
  });
  const carrier = (type: string) => ({
    id: 'h', type: 'some_hardware_block',
    params: [{ id: 'f', type, params: [null] }],
    statements: [],
  });
  const inLoop = (inner: unknown) => [
    HAT,
    { id: 'r', type: 'repeat_inf', params: [null], statements: [[inner]] },
  ];

  for (const make of [slot, carrier]) {
    const ended = new Codegen(work(inLoop(make('stop_repeat'))) as never).compile().source;
    assert.match(ended, /while \(true\) \{\n\s*break;/, '반복 중단은 break 다');
    const again = new Codegen(work(inLoop(make('continue_repeat'))) as never).compile().source;
    assert.match(again, /while \(true\) \{\n\s*\{ yield 0; continue; \}|continue;/, '이어 하기는 continue 다');
    for (const source of [ended, again]) {
      assert.doesNotThrow(() => new Function('R', source));
    }
  }

  const loose = new Codegen(work([HAT, slot('stop_repeat')]) as never).compile().source;
  assert.match(loose, /return;/);
});

/** Wrapper blocks with value slots are treated as cheats before their type is checked. */
test('컴파일러가 아는 블록에 실린 흐름 블록도 같은 치트다', () => {
  const carriers: Array<[string, unknown[]]> = [
    ['sound_something_wait_with_block', []],
    ['sound_something_second_wait_with_block', [{ id: 'n', type: 'number', params: ['0'] }]],
    ['dialog_time', [{ id: 'n', type: 'number', params: ['0'] }, 'speak']],
    ['move_xy_time', [{ id: 'n', type: 'number', params: ['0'] }, { id: 'm', type: 'number', params: ['0'] }]],
    ['rotate_by_time', [{ id: 'a', type: 'angle', params: ['0'] }]],
    ['wait_second', []],
  ];
  for (const [type, rest] of carriers) {
    const carrier = (flow: string) => ({
      id: 'c', type,
      params: [{ id: 'f', type: flow, params: [null] }, ...rest, null],
      statements: [],
    });
    const body = (flow: string) => [
      HAT,
      { id: 'r', type: 'repeat_inf', params: [null], statements: [[carrier(flow)]] },
    ];
    const ended = new Codegen(work(body('stop_repeat')) as never).compile();
    assert.match(ended.source, /while \(true\) \{\n\s*break;/, `${type}: 반복 중단`);
    const again = new Codegen(work(body('continue_repeat')) as never).compile();
    assert.match(again.source, /continue;/, `${type}: 이어 하기`);
    for (const built of [ended, again]) {
      assert.doesNotMatch(built.source, new RegExp(type.replace(/_/g, '[_]')), type);
      assert.equal(built.unknown.size, 0, type);
      assert.doesNotThrow(() => new Function('R', built.source));
    }
  }
});

/** A wrapper holding a function call keeps the call. */
test('값 자리에 함수 호출이 같이 있으면 치트로 삼키지 않는다', () => {
  const carrier = {
    id: 'c', type: 'wait_second',
    params: [
      { id: 'k', type: 'func_zz', params: [] },
      { id: 'f', type: 'continue_repeat', params: [null] },
      null,
    ],
    statements: [],
  };
  const built = new Codegen(work([
    HAT,
    { id: 'r', type: 'repeat_inf', params: [null], statements: [[carrier]] },
  ]) as never).compile();
  assert.match(built.source, /waitSecond/);
});

/** Maze repeat blocks do not yield per iteration; the spin guard bounds a frame. */
test('미로 수업의 반복 블록은 한 바퀴에 프레임을 쓰지 않는다', () => {
  const maze = (inner: unknown) => new Codegen(work([
    HAT,
    { id: 'r', type: 'ai_repeat_until_reach', params: [null], statements: [[inner]] },
  ]) as never).compile();
  const program = maze({
    id: 'm', type: 'move_y', params: [{ id: 'n', type: 'number', params: ['10'] }, null], statements: [],
  });
  assert.deepEqual([...program.unknown.keys()], [], '모르는 블록이 아니다');
  assert.doesNotMatch(program.source, /O\.moveY\(e, 10\);\n\s*yield 0;/);
  assert.match(program.source, /while \(true\) \{\n\s*if \(m0 !== O\.frame\(\)\)/);
  assert.doesNotThrow(() => new Function('R', program.source));

  const bare = new Codegen(work([
    HAT,
    { id: 'r', type: 'ai_repeat_until_reach', params: [null], statements: [[]] },
  ]) as never).compile();
  assert.doesNotMatch(bare.source, /while \(true\)/);

  const ended = maze({ id: 's', type: 'stop_repeat', params: [null], statements: [] });
  assert.match(ended.source, /while \(true\) \{[\s\S]*?\n\s*break;/);
});

/** Loops that never yield are bounded per frame. */
test('프레임을 안 넘기는 반복도 실행기를 붙잡지 못한다', async () => {
  const { compileProject } = await import('@tess/compiler');
  const { Vm } = await import('@tess/vm');
  const result = compileProject(
    'scene "s":\n  object "o":\n    when start do\n      forever:\n        skip\n      end\n    end\n  end\nend',
    { path: 'spin.tess' },
  );
  assert.ok(result.project, result.errors[0]?.message ?? '컴파일 실패');
  const machine = new Vm({ renderer: null, audio: null });
  machine.load(result.project as unknown as never);
  machine.start();
  for (let i = 0; i < 5; i += 1) {
    machine.tick();
  }
  assert.equal(machine.frame, 5, '틱마다 돌아와야 합니다');
});

test('되돌린 소스에서 주석과 문자열은 한 줄을 벗어나지 못한다', () => {
  // Line terminators recognized by the lexer.
  for (const brk of ['\n', '\r', '\u2028', '\u2029']) {
    assert.equal(
      tessComment(`note${brk}say "INJECTED"`).includes(brk),
      false,
      `tessComment ${JSON.stringify(brk)}`,
    );
    assert.equal(
      tessString(`a${brk}b`).includes(brk),
      false,
      `tessString ${JSON.stringify(brk)}`,
    );
    for (const line of tessCommentLines(`note${brk}say "INJECTED"`)) {
      assert.match(line, /^# /, line);
    }
  }
});

test('작품의 글자가 되돌린 소스의 문법을 바꾸지 못한다', async () => {
  const script = [
    {
      ...HAT,
      comment: { value: 'note\rsay "INJECTED"\u2028say "INJECTED"' },
    },
    { id: 'b', type: 'unknown_block\nsay "INJECTED"', params: [], statements: [] },
  ];
  const bytes = entFile(work(script, { name: 'o\u2028INJECTED' }));
  const out = await decompileEnt(bytes, {});
  const fragment = out.assets.find((asset) => asset.path.endsWith('.tess'));
  assert.ok(fragment, '오브젝트 조각이 나와야 합니다');
  const text = utf8(fragment.data);

  // INJECTED outside comments and strings means it became code.
  const bare = text.replace(/^\s*#.*$/gm, '').replace(/"(?:\\.|[^"\\])*"/g, '""');
  assert.doesNotMatch(bare, /INJECTED/, `문장으로 새어 나왔습니다:\n${text}`);
  assert.ok(
    parse(text, { startRule: 'ObjectFragment', validate: false }).ok,
    `되돌린 조각이 읽히지 않습니다:\n${text}`,
  );
});

test('모양·소리 파일은 내보낼 폴더 밖으로 나가지 못한다', async () => {
  const picture = {
    id: 'p',
    name: 'pic',
    filename: 'aaaaaaaa',
    imageType: 'png/../../../../ESCAPED',
    fileurl: 'temp/aa/11/image/aaaaaaaa.png',
    dimension: { width: 1, height: 1 },
  };
  const sound = {
    id: 'q',
    name: 'snd',
    filename: 'bbbbbbbb',
    ext: '.mp3/../../../../ESCAPED',
    fileurl: 'temp/bb/11/bbbbbbbb.mp3',
    duration: 1,
  };
  const project = work([], {
    selectedPictureId: 'p',
    sprite: { pictures: [picture], sounds: [sound] },
  });
  const out = await decompileEnt(entFile(project, { [picture.fileurl]: PNG, [sound.fileurl]: PNG }), {});

  const root = path.join(os.tmpdir(), 'tess-security');
  for (const asset of out.assets) {
    assert.doesNotMatch(asset.path, /(^|\/)\.\.($|\/)/, asset.path);
    const target = path.resolve(root, asset.path);
    assert.ok(target.startsWith(root + path.sep), `폴더를 벗어납니다: ${asset.path}`);
  }
});

// ---------------------------------------------------------------------------
//  .ent container
// ---------------------------------------------------------------------------

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000a49444154789c6300010000050001' +
    '0d0a2db40000000049454e44ae426082',
  'hex',
);

function tarHeader(name: string, size: number): Buffer {
  const head = Buffer.alloc(512);
  head.write(name, 0, 100, 'utf-8');
  head.write('000644 \0', 100, 8, 'utf-8');
  head.write('000000 \0', 108, 8, 'utf-8');
  head.write('000000 \0', 116, 8, 'utf-8');
  head.write(`${size.toString(8).padStart(11, '0')} `, 124, 12, 'utf-8');
  head.write('00000000000 ', 136, 12, 'utf-8');
  head.write('        ', 148, 8, 'utf-8'); // checksum placeholder
  head.write('0', 156, 1, 'utf-8');
  let sum = 0;
  for (const byte of head) sum += byte;
  head.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf-8');
  return head;
}

/** The `.ent` container: a gzipped tar with `temp/project.json` and its assets. */
function entFile(project: unknown, extra: Record<string, Buffer> = {}): Buffer {
  const parts: Buffer[] = [];
  const add = (name: string, data: Buffer) => {
    parts.push(tarHeader(name, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  };
  add('temp/project.json', Buffer.from(JSON.stringify(project), 'utf-8'));
  for (const [name, data] of Object.entries(extra)) add(name, data);
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

test('만든 .ent 를 되돌리기가 실제로 읽는다', async () => {
  // Sanity check of the container itself.
  const out = await decompileEnt(entFile(work([HAT])), {});
  assert.match(out.source, /scene/);
  assert.ok(out.assets.some((asset) => asset.path.endsWith('.tess')));
});

test('파일을 쓰는 자리가 폴더 밖 경로를 거부한다', () => {
  const load = fs.readFileSync(
    path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'packages/tessvm/src/node/load.ts'),
    'utf-8',
  );
  assert.match(load, /path\.resolve\(root, asset\.path\)/);
  assert.match(load, /startsWith\(root \+ path\.sep\)/);
});

// ---------------------------------------------------------------------------
//  Extension file urls
// ---------------------------------------------------------------------------
const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function thumbReader(): (thumb: unknown) => string | null {
  const source = stripTypeScriptTypes(
    fs.readFileSync(path.join(repoRoot, 'packages/extension/src/page/entry-project.ts'), 'utf-8'),
    { mode: 'strip' },
  );
  const sandbox: Record<string, unknown> = {
    location: { origin: 'https://playentry.org' },
    URL,
  };
  sandbox.globalThis = sandbox;
  vmModule.createContext(sandbox);
  vmModule.runInContext(
    `${source.replace(/^import[^;]*;$/gm, '').replace(/^export /gm, '')}\nthis.read = thumbUrl;`,
    sandbox,
  );
  return sandbox.read as (thumb: unknown) => string | null;
}

/** Thumbnail urls stay on playentry and carry no quote. */
test('미리보기 그림 주소는 playentry 를 벗어나지도, 따옴표를 남기지도 않는다', () => {
  const thumbUrl = thumbReader();
  assert.equal(thumbUrl('/uploads/aa/bb/thumb/cc.png'), 'https://playentry.org/uploads/aa/bb/thumb/cc.png');
  assert.equal(thumbUrl('https://evil.example/x.png'), null);
  assert.equal(thumbUrl('//evil.example/x.png'), null);
  assert.equal(thumbUrl('javascript:alert(1)'), null);
  assert.equal(thumbUrl(''), null);
  assert.equal(thumbUrl(null), null);
  for (const thumb of ['/uploads/a"),url("https://evil.example/x.png', '/uploads/a.png?q=")']) {
    const url = thumbUrl(thumb);
    assert.ok(url === null || !url.includes('"'), `따옴표가 남았습니다: ${url}`);
  }
});

/** Only playentry static file paths are kept. */
test('작품이 들고 오는 주소는 playentry 의 파일 자리만 남는다', () => {
  const read = thumbReader();
  assert.equal(read('/lib/entry-js/images/media/entrybot1.svg'), 'https://playentry.org/lib/entry-js/images/media/entrybot1.svg');
  assert.equal(read('/uploads/ab/cd/image/abcd.png?v=1#x'), 'https://playentry.org/uploads/ab/cd/image/abcd.png');
  for (const value of [
    '/api/secret.png',
    '/graphql/SELECT_PROJECT',
    '/uploads/../api/secret.png',
    '/uploads/%2e%2e/api/secret.png',
    '/uploads/..%2fapi/secret.png',
    'https://playentry.org.evil.example/uploads/a.png',
  ]) {
    assert.equal(read(value), null, value);
  }
});

/** File urls in a built work are playentry file paths. */
test('확장이 만든 작품의 파일 주소는 playentry 파일 자리만 남는다', async () => {
  const { toTessProject } = await import('../packages/extension/src/page/tess-project.ts');
  const object = (fileurl: string) => ({
    id: 'o', name: 'o', objectType: 'sprite', scene: 's', selectedPictureId: 'p',
    entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, width: 10, height: 10, regX: 5, regY: 5, visible: true },
    sprite: {
      pictures: [{ id: 'p', name: 'p', imageType: 'png', fileurl, dimension: { width: 10, height: 10 } }],
      sounds: [{ id: 'n', name: 'n', ext: '.mp3', duration: 1, fileurl: fileurl.replace(/png$/, 'mp3') }],
    },
    script: '[]',
  });
  const urls = (fileurl: string) => {
    const built = toTessProject({ ...work([]), id: 'w', name: 'w', objects: [object(fileurl)] } as never);
    const sprite = (built.project as unknown as { objects: Array<{ sprite: { pictures: Array<{ fileurl: string }>; sounds: Array<{ fileurl: string }> } }> }).objects[0]!.sprite;
    return [sprite.pictures[0]!.fileurl, sprite.sounds[0]!.fileurl];
  };
  assert.deepEqual(urls('/uploads/ab/cd/image/abcd.png'), ['/uploads/ab/cd/image/abcd.png', '/uploads/ab/cd/image/abcd.mp3']);
  assert.deepEqual(urls('https://evil.example/a.png'), ['data:,', 'data:,']);
  assert.deepEqual(urls('/api/secret.png'), ['data:,', 'data:,']);
});

/** Bare-name positions in decompiled source keep name characters only. */
test('되돌린 소스의 이름 자리는 이름 글자만 남는다', () => {
  const evil = 'https://evil.example/x.png';
  const breakout = `effect_color += 1 end costume x "${evil}" size 1 1 when start do effect_color`;
  const cases = [
    work([], { rotateMethod: `vertical costume xr "${evil}" size 1 1 rotation none` }),
    work([
      { type: 'when_run_button_click', params: [null], statements: [] },
      { type: 'set_effect_amount', params: [breakout, { type: 'number', params: ['10'] }, null], statements: [] },
    ]),
    work([
      { type: 'when_run_button_click', params: [null], statements: [] },
      { type: 'append_row_to_table', params: [breakout, 'ROW', null], statements: [] },
    ]),
    work([
      { type: 'when_run_button_click', params: [null], statements: [] },
      { type: 'set_variable', params: [breakout, { type: 'number', params: ['1'] }, null], statements: [] },
    ]),
  ];
  for (const entry of cases) {
    const { source } = decompileProject(entry as never, [], { inline: true, sizes: true, keepSvg: true });
    assert.ok(!source.includes(evil), source);
  }
  assert.equal(tessToken('a b"c\nd'), 'a_b_c_d');
  assert.equal(tessToken(''), '_');
});

/** Kernel plan comments keep name characters only. */
test('커널 계획의 주석에는 이름 글자만 남는다', () => {
  const result = compileProject(`
var total = 0
function step(n):
  total += n
  return 0
end
scene "s":
  object "o":
    when start do
      total = step(1)
    end
  end
end`, { path: 'kernel.tess' });
  assert.ok(result.project, result.errors[0]?.message);
  const ids = result.project.functions.map((fn: { id: string }) => fn.id);
  let text = JSON.stringify(result.project);
  const evil = (id: string) => `${id}\nglobalThis.__kernelPwn = 1;//`;
  for (const id of ids) {
    for (const name of [id, `func_${id}`]) {
      const swapped = name === id ? evil(id) : `func_${evil(id)}`;
      text = text.split(JSON.stringify(name)).join(JSON.stringify(swapped));
      text = text.split(`\\"${name}\\"`).join(JSON.stringify(JSON.stringify(swapped)).slice(1, -1));
    }
  }
  const vm = new Vm({ renderer: null, audio: null, kernel: () => null });
  vm.load(JSON.parse(text));
  assert.ok(vm.kernelPlan, '계획이 없습니다');
  assert.equal((globalThis as { __kernelPwn?: unknown }).__kernelPwn, undefined);
  assert.doesNotMatch(vm.kernelPlan.javascript, /^\s*globalThis/m);
  assert.doesNotMatch(vm.kernelPlan.source, /^\s*globalThis/m);
});

// ---------------------------------------------------------------------------
//  run server
// ---------------------------------------------------------------------------
async function withVmServer(body: (server: { port: number }) => Promise<void>) {
  const result = compileProject('scene "s":\n  text "t":\n    text_content = "x"\n  end\nend', {
    path: 'main.tess',
  });
  assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('\n'));
  const server = await serveVm({
    project: result.project!,
    assets: result.assets,
    assetDirs: [],
    name: 'security',
    port: 0,
  });
  try {
    await body(server);
  } finally {
    await server.close();
  }
}

/** One raw http request with custom headers. */
function request(
  port: number,
  options: { path: string; method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const call = http.request(
      { host: '127.0.0.1', port, path: options.path, method: options.method ?? 'GET', headers: options.headers },
      (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text }));
      },
    );
    call.on('error', reject);
    call.end(options.body);
  });
}

/** Requests are accepted only under the local host name. */
test('run 서버는 자기 이름으로 오지 않은 요청을 거절한다', async () => {
  await withVmServer(async ({ port }) => {
    assert.equal((await request(port, { path: '/project.json' })).status, 200);
    assert.equal(
      (await request(port, { path: '/project.json', headers: { host: 'work.example' } })).status,
      403,
    );
    assert.equal(
      (await request(port, { path: '/vm/web/boot.ts', headers: { host: 'work.example' } })).status,
      403,
    );
  });
});

/** `/__log` accepts only same-page requests. */
test('오류 기록 자리는 이 페이지가 보낸 것만 받는다', async () => {
  await withVmServer(async ({ port }) => {
    const log = JSON.stringify({ kind: 'k', message: 'm' });
    const sent = await request(port, {
      path: '/__log',
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://work.example' },
      body: log,
    });
    assert.equal(sent.status, 403);
    const own = await request(port, {
      path: '/__log',
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      body: log,
    });
    assert.equal(own.status, 204);
  });
});

test('터미널에 적히는 글에서는 제어 문자가 빠진다', async () => {
  const printed: string[] = [];
  const wasError = console.error;
  console.error = (...parts: unknown[]) => { printed.push(parts.join(' ')); };
  try {
    await withVmServer(async ({ port }) => {
      const response = await request(port, {
        path: '/__log',
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({
          kind: '오류',
          message: `\u001b[2J\u001b]0;bell\u0007`,
          stack: `줄1\n\u001b[31m줄2`,
        }),
      });
      assert.equal(response.status, 204);
    });
  } finally {
    console.error = wasError;
  }
  const all = printed.join('\n');
  assert.ok(all.includes('오류'), all);
  assert.doesNotMatch(all, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  assert.match(all, /줄1\n/);
  assert.ok(all.includes('줄2'), all);
});

/** Only the fixed translate route is forwarded. */
test('번역 호출은 정해진 자리와 방법으로만 넘어간다', async () => {
  await withVmServer(async ({ port }) => {
    assert.equal(
      (await request(port, { path: '/api/expansionBlock/papago/translate/n2mt', method: 'POST' })).status,
      404,
    );
    assert.equal(
      (await request(port, { path: '/api/expansionBlock/papago/../../../etc/passwd' })).status,
      404,
    );
    assert.equal((await request(port, { path: '/api/expansionBlock/tts/read.mp3' })).status, 404);
    assert.equal(
      (await request(port, {
        path: '/api/expansionBlock/papago/translate/n2mt',
        headers: { host: 'work.example' },
      })).status,
      403,
    );
  });
});

test('잘못된 % 가 든 주소는 400 으로 거절하고 서버는 계속 돈다', async () => {
  await withVmServer(async ({ port }) => {
    assert.equal((await request(port, { path: '/%E0%A4%A' })).status, 400);
    assert.equal((await request(port, { path: '/%' })).status, 400);
    assert.equal((await request(port, { path: '/project.json' })).status, 200);
  });
});

test('번역 주소는 정해진 끝점만 playentry 로 넘어간다', () => {
  assert.equal(
    papagoTarget('/api/expansionBlock/papago/translate/n2mt?text=a&source=ko'),
    'https://playentry.org/api/expansionBlock/papago/translate/n2mt?text=a&source=ko',
  );
  assert.equal(papagoTarget('/api/expansionBlock/papago/dect/langs?query=a'), 'https://playentry.org/api/expansionBlock/papago/dect/langs?query=a');
  assert.equal(papagoTarget('/api/expansionBlock/papago/%2e%2e/%2e%2e/graphql'), null);
  assert.equal(papagoTarget('/api/expansionBlock/papago/translate/../../../graphql'), null);
  assert.equal(papagoTarget('/api/expansionBlock/papago/translate/n2mt/extra'), null);
  assert.equal(papagoTarget('//evil.example/api/expansionBlock/papago/translate/n2mt'), null);
  assert.equal(papagoTarget('/api/expansionBlock/papago/'), null);
});

test('확장 블록 주소는 날씨·행사·재난·행동요령 끝점만 playentry 로 넘어간다', () => {
  const entry = 'https://playentry.org';
  for (const ok of [
    '/api/expansionBlock/weather/now', '/api/expansionBlock/weather/week', '/api/expansionBlock/weather/hour',
    '/api/expansionBlock/disasterAlert', '/api/expansionBlock/ko/festival/3035607',
    '/api/expansionBlock/behaviorConduct/01/01001', '/api/expansionBlock/emergencyActionGuidelines/03/03002',
    '/api/expansionBlock/ko/festival?area=1&month=12&list=N', '/api/expansionBlock/ko/festival?area=31&month=1&page=2',
  ]) {
    assert.equal(expansionTarget(ok), entry + ok, ok);
  }
  for (const bad of [
    '/api/expansionBlock/weather/today', '/api/expansionBlock/weather/now?x=1',
    '/api/expansionBlock/weather/%2e%2e/%2e%2e/graphql', '/api/expansionBlock/weather/../../graphql',
    '/api/expansionBlock/ko/festival?area=1&month=12', '/api/expansionBlock/ko/festival?area=1&month=12&list=N&x=1',
    '/api/expansionBlock/ko/festival/abc', '/api/expansionBlock/behaviorConduct/01/01001/x',
    '//evil.example/api/expansionBlock/weather/now', '/graphql',
  ]) {
    assert.equal(expansionTarget(bad), null, bad);
  }
});

async function withPlayerServer(body: (port: number) => Promise<void>) {
  const result = compileProject('scene "s":\n  text "t":\n    text_content = "x"\n  end\nend', {
    path: 'main.tess',
  });
  const server = await serveProject({
    project: result.project!,
    assets: result.assets,
    name: 'security',
    port: 0,
    reload: false,
  });
  try {
    await body(Number(new URL(server.url).port));
  } finally {
    await server.close();
  }
}

test('player 서버도 잘못된 주소·다른 이름·다른 페이지의 기록을 거절한다', async () => {
  await withPlayerServer(async (port) => {
    assert.equal((await request(port, { path: '/%E0%A4%A' })).status, 400);
    assert.equal((await request(port, { path: '/project.json' })).status, 200);
    assert.equal((await request(port, { path: '/project.json', headers: { host: 'work.example' } })).status, 403);
    const log = JSON.stringify({ kind: 'k', message: 'm' });
    const sent = await request(port, {
      path: '/__log',
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://work.example' },
      body: log,
    });
    assert.equal(sent.status, 403);
  });
});
