/** Fast paths: on only for works declaring `$TESSVM`, with the same results as the old path. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@tess/compiler';
import { Vm } from '@tess/vm';
import { flatPolygon, isFanSafe } from '../packages/tessvm/src/render/fill-geometry.ts';
import * as cast from '../packages/tessvm/src/runtime/cast.ts';

function projectOf(source: string): never {
  const result = compileProject(source, { path: 'test.tess' });
  assert.ok(result.project, result.errors[0]?.message ?? '컴파일 실패');
  return result.project as unknown as never;
}

function runVm(source: string, fastPaths: boolean | 'auto', kernel = false): Vm {
  const vm = new Vm({ renderer: null, audio: null, fastPaths, kernel: kernel ? () => null : undefined });
  vm.load(projectOf(source));
  vm.start();
  return vm;
}

function snapshot(vm: Vm): string {
  return JSON.stringify(vm.variables.map((variable) => [
    variable.name,
    variable.getValue(),
    variable.isList ? variable.array.map((item) => item.data) : null,
  ]));
}

const wrap = (body: string, extra = '') => `${extra}
scene "s":
  object "o":
    when start do
${body
  .split('\n')
  .map((line) => `      ${line}`)
  .join('\n')}
    end
  end
end`;

const FUNCTIONS = `
function 더하기(a, b):
  var t = 0
  t = a + b
  return t
end

function 피보(n):
  var t = 0
  if (n < 2):
    t = n
  else:
    t = 피보(n - 1) + 피보(n - 2)
  end
  return t
end

function 합(n):
  var i = 0
  var s = 0
  while (i < n):
    i += 1
    s = 더하기(s, i)
    skip
  end
  return s
end

function 채우기(n):
  var i = 0
  while (i < n):
    i += 1
    in L add 합(i)
    skip
  end
end

function 천천히(n):
  repeat n:
    느림 += 1
  end
end

function 앞(a, b):
  var t = 0
  t = a
  if (b == 1):
    stop
  end
  t = 99
  return t
end
`;

const PROGRAM = FUNCTIONS + wrap(
  'a = 더하기(0.1, 0.2)\nb = 피보(12)\nc = 합(100)\n채우기(30)\nd = 앞(7, 1)\ne = 앞(7, 0)\n천천히(5)\nf = 1',
  'var a = 0\nvar b = 0\nvar c = 0\nvar d = 0\nvar e = 0\nvar f = 0\nvar 느림 = 0\nlist L = []',
);

test('$TESSVM 을 선언한 작품에만 빠른 경로가 켜진다', () => {
  const plain = runVm(wrap('a = 1', 'var a = 0'), 'auto');
  assert.equal(plain.fastPaths, false);
  const tess = runVm(wrap('a = 1', 'var TESSVM as "$TESSVM" = 0\nvar a = 0'), 'auto');
  assert.equal(tess.fastPaths, true);
});

test('프레임을 넘기지 않고 되부르지 않는 함수만 일반 함수가 된다', () => {
  const vm = new Vm({ renderer: null, audio: null, fastPaths: true });
  const project = projectOf(PROGRAM);
  vm.load(project);
  const source = vm.compiledSource(project as never);
  const names = (project as unknown as { functions: Array<{ id: string; content: string }> }).functions;
  const direct = new Set([...source.matchAll(/^FP\[(\d+)\] = function \(/gm)].map((match) => Number(match[1])));
  const label = (index: number) => {
    const content = String(names[index]!.content);
    return ['더하기', '피보', '합', '채우기', '천천히', '앞'].find((name) => content.includes(name)) ?? String(index);
  };
  const picked = new Set([...direct].map(label));
  assert.ok(picked.has('더하기'));
  assert.ok(picked.has('합'));
  assert.ok(picked.has('채우기'));
  assert.ok(picked.has('앞'));
  assert.ok(!picked.has('피보'));
  assert.ok(!picked.has('천천히'));
});

test('빠른 경로도 예전 경로와 같은 값과 같은 프레임 흐름을 낸다', () => {
  const slow = runVm(PROGRAM, false);
  const fast = runVm(PROGRAM, true);
  for (let frame = 0; frame < 12; frame += 1) {
    assert.equal(snapshot(fast), snapshot(slow), `${frame} 번째 프레임`);
    slow.tick();
    fast.tick();
  }
  const value = (vm: Vm, name: string) => Number(vm.variables.find((item) => item.name === name)!.getValue());
  assert.equal(value(fast, 'a'), 0.3);
  assert.equal(value(fast, 'b'), 144);
  assert.equal(value(fast, 'c'), 5050);
  assert.equal(value(fast, 'd'), 7);
  assert.equal(value(fast, 'e'), 99);
  assert.equal(value(fast, '느림'), 5);
  assert.equal(value(fast, 'f'), 1);
});

test('빠른 경로는 리스트 항목을 값 그대로 두고, 리스트 블록은 같은 결과를 낸다', () => {
  const body = [
    'in L add 1',
    'in L add "가"',
    'in L add 2.5',
    'in L insert 9 at 2',
    'in L insert 8 at 99',
    'L[3] = 7',
    'L[99] = 6',
    'remove L[1]',
    'remove L[length(L)]',
    'remove L[0]',
    'a = L[1]',
    'b = L[last]',
    'c = L[50]',
    'd = length(L)',
    'if contains(L, "7"):',
    '  e = 1',
    'end',
    'in M add L[2]',
  ].join('\n');
  const source = wrap(body, 'var a = 0\nvar b = 0\nvar c = 0\nvar d = 0\nvar e = 0\nlist L = [5]\nlist M = []');
  const slow = runVm(source, false);
  const fast = runVm(source, true);
  slow.tick();
  fast.tick();
  assert.equal(snapshot(fast), snapshot(slow));
  const list = fast.variables.find((variable) => variable.name === 'L')!;
  const plain = slow.variables.find((variable) => variable.name === 'L')!;
  assert.deepEqual(list.values, plain.array.map((item) => item.data));
  assert.equal(plain.values, null);
  // A start over puts back what the work was saved with, still packed.
  fast.stop();
  fast.start();
  assert.deepEqual(list.values, [5]);
});

const MIXED = `
function 섞기(x):
  var t = 0
  var u = "10"
  t = x + 1
  if (u > 9):
    t = t + "가"
  end
  if (x == "2"):
    t = t + 0.1
  end
  if ("abc" == "ABC"):
    t = 0
  end
  return t
end
` + wrap(
  'a = 섞기("2")\nb = 섞기(2.5)\nc = "3" + 4\nd = L["2"] + L[3]\ne = 0.1 + 0.2\nif (" " == 0):\n  f = 1\nend\ng = 2147483647 + 1',
  'var a = 0\nvar b = 0\nvar c = 0\nvar d = 0\nvar e = 0\nvar f = 0\nvar g = 0\nlist L = [1, "2", "가"]',
);

test('빠른 코드는 지역 변수를 자바스크립트 변수로 두고, 꺼진 작품의 코드는 그대로다', () => {
  const project = projectOf(MIXED);
  const source = (fastPaths: boolean) => {
    const vm = new Vm({ renderer: null, audio: null, fastPaths });
    vm.load(project);
    return vm.compiledSource(project);
  };
  const fast = source(true);
  const plain = source(false);
  assert.match(fast, /let l0 = /);
  assert.match(fast, /const ip = /);
  assert.doesNotMatch(plain, /const ip = |\bsv\(|\blv\(|let l0 = /);
  assert.match(plain, /const L = \{/);
});

test('빠른 코드의 덧셈·비교·리스트 읽기는 글자 섞인 값에서도 예전과 같다', () => {
  const slow = runVm(MIXED, false);
  const fast = runVm(MIXED, true);
  slow.tick();
  fast.tick();
  assert.equal(snapshot(fast), snapshot(slow));
});

const HELD = `
function 돌기():
  var i = 0
  var j = 0
  while (i < 40):
    i += 1
    j = 0
    while (j < 4):
      j += 1
      g = g + L[j] * h
      m = m * i
      if (m > 1000000):
        m = 1
      end
      skip
    end
    if (g > 500):
      break
    end
    skip
  end
  k = g + "끝"
end

function 멈춤():
  var i = 0
  while (true):
    i += 1
    g2 = g2 + i * 3
    if (i == 25):
      stop
    end
    skip
  end
end
` + wrap(
  '돌기()\n멈춤()\nf = 1',
  'var g = 0\nvar g2 = "1"\nvar h = "3"\nvar m = "2.5"\nvar k = 0\nvar f = 0\nlist L = [1, "2", "가", 0.5]',
);

test('반복이 전역 변수를 지역에 담아 돌아도 빠져나온 뒤 값이 예전과 같다', () => {
  const project = projectOf(HELD);
  const vm = new Vm({ renderer: null, audio: null, fastPaths: true });
  vm.load(project);
  const source = vm.compiledSource(project);
  assert.match(source, /\{ let h\d+ = v\d+\.value/);
  assert.match(source, /if \(w\d+\) svv\(/);
  const slow = runVm(HELD, false);
  const fast = runVm(HELD, true);
  for (let frame = 0; frame < 4; frame += 1) {
    assert.equal(snapshot(fast), snapshot(slow), `${frame} 번째 프레임`);
    slow.tick();
    fast.tick();
  }
  assert.equal(Number(fast.variables.find((item) => item.name === 'f')!.getValue()), 1);
});

test('지역 변수 id 가 Object.prototype 의 이름이어도 빠른 코드는 같은 값을 낸다', () => {
  const project = projectOf(PROGRAM) as unknown as {
    functions: Array<{ content: string; localVariables?: Array<{ id: string }> }>;
  };
  for (const fn of project.functions) {
    const local = fn.localVariables?.[0];
    if (!local) continue;
    fn.content = fn.content.split(JSON.stringify(local.id)).join('"constructor"');
    local.id = 'constructor';
  }
  const run = (fastPaths: boolean) => {
    const vm = new Vm({ renderer: null, audio: null, fastPaths });
    vm.load(structuredClone(project) as never);
    vm.start();
    for (let frame = 0; frame < 12; frame += 1) vm.tick();
    return snapshot(vm);
  };
  assert.equal(run(true), run(false));
});

/** fl(D(a) op D(b)) in BigInt, D(x) being the decimal `String(x)` writes: what bignumber.js computes. */
function decimalReference(a: number, op: '+' | '-' | '*', b: number): number {
  if (a === 0 || b === 0 || !Number.isFinite(a) || !Number.isFinite(b)) {
    return op === '+' ? a + b : op === '-' ? a - b : a * b;
  }
  const parts = (x: number): [bigint, number] => {
    const [digits, exponent = '0'] = String(x).split('e');
    const dot = digits!.indexOf('.');
    return [BigInt(digits!.replace('.', '')), Number(exponent) - (dot < 0 ? 0 : digits!.length - dot - 1)];
  };
  const [ma, ka] = parts(a);
  const [mb, kb] = parts(op === '-' ? -b : b);
  if (op === '*') {
    return Number(`${ma * mb}e${ka + kb}`);
  }
  const k = Math.min(ka, kb);
  const total = ma * 10n ** BigInt(ka - k) + mb * 10n ** BigInt(kb - k);
  return total === 0n ? 0 : Number(`${total}e${k}`);
}

const EXACT = { '+': cast.exactArithmetic.addNum, '-': cast.exactArithmetic.subNum, '*': cast.exactArithmetic.mulNum };

test('빠른 경로의 10진 산술은 엔트리(bignumber.js)가 낸 값과 같다', () => {
  // Expected values from bignumber.js 4.0.4 configured as Entry does; the first six are
  // where rounding onto the operands' decimal grid lands one double off.
  const cases: Array<[number, '+' | '-' | '*', number, number]> = [
    [-14.6, '+', 0.9848073421176119, -13.615192657882389],
    [32.428, '+', 0.2347428032447247, 32.662742803244726],
    [-50.777, '-', 0.8484487185371037, -51.6254487185371],
    [-7.7, '-', -0.3905036752693694, -7.30949632473063],
    [-17.1, '*', 0.2336685778926448, -3.9957326819642263],
    [-87.27, '*', -0.6129807553543447, 53.494830519773664],
    [0.1, '+', 0.2, 0.3],
    [0.3, '-', 0.1, 0.2],
    [1.1, '*', 1.1, 1.21],
    [0.1, '*', 3, 0.3],
    [2 ** 53, '+', 1, 2 ** 53],
    [2 ** 60, '+', 0.5, 2 ** 60],
    [2 ** 60, '*', 3, 3458764513820541000],
    [1e-30, '+', 3.3, 3.3],
    [5e-324, '+', 1, 1],
    [1.5e-300, '*', 2.5e-10, 3.75e-310],
    [4503599627370495.5, '+', 0.25, 4503599627370496],
    [9.313225746154785e-10, '*', 3, 2.7939677238464355e-9],
    [1e21, '+', 0.5, 1e21],
    [3.0000000000000004, '-', 1, 2.0000000000000004],
    [0, '*', -5, -0],
    [-0, '+', -0, -0],
    [-0, '+', 0, 0],
    [0.5, '-', 0.5, 0],
    [Infinity, '+', 1, Infinity],
    [Infinity, '-', Infinity, NaN],
  ];
  for (const [a, op, b, want] of cases) {
    assert.ok(Object.is(EXACT[op](a, b), want), `${a} ${op} ${b}`);
    assert.ok(Object.is(decimalReference(a, op, b), want), `reference ${a} ${op} ${b}`);
  }
  assert.ok(!Object.is(cast.addNum(-14.6, 0.9848073421176119), -13.615192657882389));
  assert.equal(cast.exactArithmetic.calcPlus('0.1', 0.2), 0.3);
  assert.equal(cast.exactArithmetic.calcPlus('가', 1), '가1');
});

test('빠른 경로의 10진 산술은 여러 크기·자릿수의 값에서 BigInt 로 센 값과 같다', () => {
  let seed = 7;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const sign = () => (random() < 0.5 ? -1 : 1);
  const kinds: Array<() => number> = [
    () => Math.round((random() - 0.5) * 2e6) / 10 ** Math.floor(random() * 8),
    () => Math.sin(random() * 1000) * 10 ** Math.floor(random() * 6 - 2),
    () => sign() * random() * 10 ** -Math.floor(6 + random() * 40),
    () => Math.floor((random() - 0.5) * 2 ** Math.floor(random() * 62)),
    () => sign() * 2 ** Math.floor(random() * 120 - 60) * (1 + Math.floor(random() * 3 - 1) * Number.EPSILON),
    () => sign() * 10 ** Math.floor(random() * 30 - 15),
    () => sign() * Math.floor(random() * 2 ** 40) / 2 ** Math.floor(random() * 45),
  ];
  const ops = ['+', '-', '*'] as const;
  for (let i = 0; i < 30000; i += 1) {
    const a = kinds[Math.floor(random() * kinds.length)]!();
    const pick = random();
    const b = pick < 0.05 ? -a * (1 + Number.EPSILON) : kinds[Math.floor(random() * kinds.length)]!();
    const op = ops[i % 3]!;
    assert.ok(Object.is(EXACT[op](a, b), decimalReference(a, op, b)), `${a} ${op} ${b}`);
  }
});

const TABLED = `table T:
  columns "a", "b", "c"
  row 1, "2", "LAST"
  row 0.5, 3, "가"
  row "", -4, 2.25
end
function 읽기():
  var i = 0
  while (i < 3):
    i += 1
    s = s + T[i + 1, 1] * 3 - T[i + 1, 2]
    L[T[2, 2]] = L[T[2, 2]] + i
    skip
  end
  x = L[T[2, 3]]
  T[2, 2] = 3
  y = T[2, 2] - 1
  z = T[0, 1] - T[2, 9] - T[2, 1.5]
  L[1.5] = 9
  L[99] = 9
  w = 2147483647 - -1
  u = 0.75 - 0.5
end
` + wrap('읽기()\n읽기()', 'var s = 0\nvar x = 0\nvar y = 0\nvar z = 0\nvar w = 0\nvar u = 0\nlist L = [1, 2, 3]');

test('빠른 코드의 테이블 숫자 읽기·리스트 바꾸기·빼기는 예전과 같은 값을 낸다', () => {
  const project = projectOf(TABLED);
  const vm = new Vm({ renderer: null, audio: null, fastPaths: true });
  vm.load(project);
  const source = vm.compiledSource(project);
  assert.match(source, /O\.tableNumber\(/);
  assert.match(source, /O\.tableIndex\(/);
  assert.match(source, /lw\(v\d+, /);
  assert.match(source, /C\.subD\(\)/);
  const slow = runVm(TABLED, false);
  const fast = runVm(TABLED, true);
  for (let frame = 0; frame < 3; frame += 1) {
    assert.equal(snapshot(fast), snapshot(slow), `${frame} 번째 프레임`);
    slow.tick();
    fast.tick();
  }
  assert.equal(snapshot(fast), snapshot(slow));
});

test('빠른 경로 작품만 엔트리와 같은 정확한 10진 산술을 쓴다', () => {
  const plain = runVm(wrap('a = 1', 'var a = 0'), 'auto');
  const tess = runVm(wrap('a = 1', 'var TESSVM as "$TESSVM" = 0\nvar a = 0'), 'auto');
  assert.equal(plain.cast.subNum, cast.subNum);
  assert.equal(tess.cast.subNum, cast.exactArithmetic.subNum);
});

test('빠른 경로는 밀린 프레임을 시간 예산까지만 따라잡는다', (t) => {
  const source = (tess: string) => wrap('forever:\n  n += 1\nend', `${tess}var n = 0`);
  // Each clock read moves 20 ms, so one tick already spends the budget.
  let clock = 0;
  t.mock.method(performance, 'now', () => (clock += 20));
  const frames = (vm: Vm) => {
    vm.advance(1000);
    vm.advance(1000 + 1000);
    return Number(vm.variables.find((variable) => variable.name === 'n')!.getValue());
  };
  const plain = runVm(source(''), 'auto');
  const fast = runVm(source('var TESSVM as "$TESSVM" = 0\n'), 'auto');
  // The first advance runs one tick; the second is a second of debt.
  assert.ok(frames(plain) >= 4, '빠른 경로가 아닌 작품은 예전처럼 여러 번 따라잡습니다');
  assert.equal(frames(fast), 2);
});

test('빠른 경로에서도 커널이 붙고 같은 값을 낸다', () => {
  const source = FUNCTIONS + wrap(
    'forever:\n  a = 더하기(a, 1.5)\nend',
    'var TESSVM as "$TESSVM" = 0\nvar a = 0',
  );
  const plain = runVm(source, false);
  const kernel = runVm(source, 'auto', true);
  assert.equal(kernel.fastPaths, true);
  for (let frame = 0; frame < 40; frame += 1) {
    plain.tick();
    kernel.tick();
  }
  assert.equal(snapshot(kernel), snapshot(plain));
  assert.ok(kernel.kernel, '커널이 붙지 않았습니다');
  assert.ok(kernel.kernel!.stats.runs > 0, '직접 부른 함수가 커널을 거치지 않았습니다');
});

test('채우기 꼭짓점은 Graphics 가 받는 것처럼 겹친 점과 닫는 점을 뺀다', () => {
  const out: number[] = [];
  assert.equal(flatPolygon([0, 0, 0, 0, 10, 0, 10, 10, 0, 0], out), 3);
  assert.deepEqual(out, [0, -0, 10, -0, 10, -10]);
  assert.equal(flatPolygon([1, 2], out), 1);
});

test('부채꼴로 자르는 것은 삼각형과 볼록한 사각형뿐이다', () => {
  const corners = (points: number[]) => {
    const out: number[] = [];
    return { out, count: flatPolygon(points, out) };
  };
  const square = corners([0, 0, 10, 0, 10, 10, 0, 10]);
  assert.ok(isFanSafe(square.out, square.count));
  const triangle = corners([0, 0, 10, 0, 5, 5]);
  assert.ok(isFanSafe(triangle.out, triangle.count));
  const dart = corners([0, 0, 10, 5, 0, 10, 3, 5]);
  assert.ok(!isFanSafe(dart.out, dart.count));
  const bowtie = corners([0, 0, 10, 10, 10, 0, 0, 10]);
  assert.ok(!isFanSafe(bowtie.out, bowtie.count));
  const pentagon = corners([0, 0, 10, 0, 12, 6, 5, 10, -2, 6]);
  assert.ok(!isFanSafe(pentagon.out, pentagon.count));
});

test('부스트를 끄면 채우기 꼭짓점은 뒤집지 않은 조각 그대로 받는다', () => {
  const out: number[] = [];
  assert.equal(flatPolygon([0, 0, 10, 0, 10, 10, 10, 10], out, false), 3);
  assert.deepEqual(out, [0, 0, 10, 0, 10, 10]);
});
