/**
 * Integer kernel: which functions `planIntKernel` takes, and that runs with it end with the same
 * variables and lists, value and type, as the block runner alone. Build cases skip without moonbit.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@tess/compiler';
import { Vm, buildIntKernel, moonPath } from '@tess/vm';
import type { IntKernelPlan } from '@tess/vm';

const hasMoon = moonPath() !== null;

function project(source: string): never {
  const result = compileProject(source, { path: 'int-kernel.tess' });
  assert.ok(result.project, result.errors[0]?.message ?? '컴파일 실패');
  return result.project as unknown as never;
}

function planOf(source: string): IntKernelPlan {
  const vm = new Vm({ renderer: null, audio: null, intKernel: () => null });
  vm.load(project(source));
  assert.ok(vm.intKernelPlan, '계획이 없습니다');
  return vm.intKernelPlan;
}

function runWork(source: string, ticks: number, withKernel: boolean): Vm {
  const vm = new Vm({
    renderer: null,
    audio: null,
    intKernel: withKernel
      ? (plan) => buildIntKernel(plan.source, [...plan.roots.values()].map((root) => root.name))?.wasm ?? null
      : null,
  });
  vm.load(project(source));
  if (withKernel) {
    assert.ok(vm.intKernel, '정수 커널이 붙지 않았습니다');
  }
  vm.start();
  for (let at = 0; at < ticks; at += 1) {
    vm.tick();
  }
  return vm;
}

/**
 * Every variable and list. Text that prints back as the same number counts as that number
 * (the kernel stores numbers); any other text keeps its type.
 */
function snapshot(vm: Vm): string {
  const show = (value: unknown) =>
    typeof value === 'string' && value !== '' && String(Number(value)) === value
      ? `number:${value}`
      : `${typeof value}:${String(value)}`;
  return vm.variables
    .map((variable) =>
      variable.isList
        ? `${variable.name}=[${variable.array.map((item) => show(item.data)).join(',')}]`
        : `${variable.name}=${show(variable.getValue())}`,
    )
    .join('\n');
}

function assertSameAsJavascript(source: string, ticks: number): Vm {
  const withKernel = runWork(source, ticks, true);
  const without = runWork(source, ticks, false);
  assert.equal(snapshot(withKernel), snapshot(without));
  return withKernel;
}

const SIEVE = `
var found = 0
var ret = 0
list flags = []

function sieve(n):
  var i = 2
  var j = 0
  found = 0
  while (i <= n):
    if (flags[i] == 0):
      found = (found + 1)
      j = (i * i)
      while (j <= n):
        flags[j] = 1
        j = (j + i)
        skip
      end
    end
    i = (i + 1)
    skip
  end
  return found
end

scene "s":
  object "o":
    when start do
      repeat 200:
        in flags add 0
        skip
      end
      ret = sieve(200)
    end
  end
end`;

test('반복이 프레임을 넘기지 않는 정수 함수는 정수 커널이 가져간다', () => {
  const plan = planOf(SIEVE);
  assert.equal(plan.roots.size, 1);
  assert.equal(plan.lists.length, 1);
});

test('한 바퀴가 프레임을 쓰는 반복은 가져가지 않는다', () => {
  const plan = planOf(SIEVE.replaceAll('    skip\n', '\n'));
  assert.equal(plan.roots.size, 0);
  assert.match([...plan.rejected.values()].join(' '), /loop round costs a frame/);
});

test('나눗셈 / 를 그대로 쓰면 가져가지 않는다', () => {
  const plan = planOf(SIEVE.replace('found = (found + 1)', 'found = (found + (i / 2))'));
  assert.equal(plan.roots.size, 0);
});

test('체: 정수 커널과 블록 실행기가 같은 값을 남긴다', { skip: !hasMoon }, () => {
  const vm = assertSameAsJavascript(SIEVE, 3);
  assert.equal(Number(vm.variables.find((v) => v.name === 'found')!.getValue()), 46);
  assert.ok(vm.intKernel!.stats.runs > 0);
});

test('글자로 된 수, 범위 밖 읽기·쓰기, 내림·반올림 나눗셈, 64비트 값', { skip: !hasMoon }, () => {
  const source = `
var out = 0
var ret = 0
list cells = ["63", "7", "-8", 4, "12"]
list big = [0, 0, 0]

function mix():
  var i = 1
  var acc = 0
  while (i <= 6):
    acc = ((acc + cells[i]) + cells[(i + 10)])
    cells[(i + 20)] = 9
    i = (i + 1)
    skip
  end
  cells[2] = (cells[2] * 3)
  cells[3] = round((cells[3] - 1) / 2)
  big[1] = (1099511627776 * 3)
  big[2] = floor((0 - 7) / 2)
  big[3] = ceil((0 - 7) / 2)
  out = ((acc // 3) + (acc % 5))
  return acc
end

scene "s":
  object "o":
    when start do
      ret = mix()
    end
  end
end`;
  const vm = assertSameAsJavascript(source, 2);
  // Cells the kernel did not change keep their text.
  assert.equal(vm.variables.find((v) => v.name === 'cells')!.array[0]!.data, '63');
});

test('2^53 을 넘는 곱은 자바스크립트로 돌아가 같은 값을 낸다', { skip: !hasMoon }, () => {
  const source = `
var out = 0
var ret = 0
list cells = [1, 2]

function grow():
  var x = 3
  var i = 0
  while (i < 40):
    x = (x * 7)
    i = (i + 1)
    skip
  end
  cells[1] = (x - (x - 5))
  out = x
  return 0
end

scene "s":
  object "o":
    when start do
      ret = grow()
    end
  end
end`;
  const vm = assertSameAsJavascript(source, 2);
  assert.equal(vm.intKernel!.stats.runs, 0);
  assert.ok(vm.intKernel!.stats.traps > 0);
});
