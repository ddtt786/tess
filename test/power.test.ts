/**
 * Checks powers and n-th roots built from Entry's square, root, ln and arithmetic blocks
 * by evaluating the generated block tree against `Math.pow`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@tess/compiler';
import { verifyEntryProject } from '@tess/compiler';

/**
 * Compiles one expression and returns its block tree and project.
 *
 * @param expression - expression source
 * @returns block tree and project
 */
function build(expression: string) {
  const source = `scene "s":
  object "o":
    when start do
      var 값 = ${expression}
    end
  end
end`;
  const result = compileProject(source, { path: 'x.tess' });
  assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('\n'));
  return { block: JSON.parse(result.project!.objects[0]!.script)[0][1].params[1], project: result.project! };
}

/**
 * Evaluates Entry value blocks, supporting only those expressions need.
 *
 * @param project - project
 * @returns evaluator for a block
 */
function makeRunner(project: any) {
  const definitions = new Map(project.functions.map((fn: any) => [fn.id, JSON.parse(fn.content)[0][0]]));

  return function run(block: any, args: Record<string, number> = {}): number {
    if (block === null || typeof block !== 'object') return Number(block);
    switch (block.type) {
      case 'number': case 'text':
        return Number(block.params[0]);
      case 'calc_operation': {
        const value = run(block.params[1], args);
        const ops: Record<string, number> = { square: value * value, root: Math.sqrt(value), ln: Math.log(value) };
        return ops[block.params[3]]!;
      }
      case 'calc_basic': {
        const left = run(block.params[0], args);
        const right = run(block.params[2], args);
        const ops: Record<string, number> = {
          PLUS: left + right, MINUS: left - right, MULTI: left * right, DIVIDE: left / right,
        };
        return ops[block.params[1]]!;
      }
      default: {
        if (block.type.startsWith('func_')) {
          const create = definitions.get(block.type.slice(5)) as any;
          const names: string[] = [];
          let field = create.params[0].params[1];
          while (field) { names.push(field.params[0].type); field = field.params[1]; }
          const inner = Object.fromEntries(names.map((type, i) => [type, run(block.params[i], args)]));
          return run(create.params[3], inner);
        }
        if (block.type in args) return args[block.type]!;
        throw new Error(`계산할 수 없는 블록: ${block.type}`);
      }
    }
  };
}

function countBlocks(block: any): number {
  if (!block || typeof block !== 'object') return 0;
  return 1 + (block.params ?? []).reduce((sum: number, param: any) => sum + countBlocks(param), 0);
}

function value(expression: string) {
  const { block, project } = build(expression);
  assert.deepEqual(verifyEntryProject(project), []);
  return { result: makeRunner(project)(block), blocks: countBlocks(block) };
}

const exact = (expression: string, expected: number) => test(`정확: ${expression}`, () => {
  const { result } = value(expression);
  assert.equal(result, expected);
});

const close = (expression: string, expected: number, tolerance = 1e-9) => test(`근사: ${expression}`, () => {
  const { result } = value(expression);
  const error = Math.abs(result - expected) / Math.abs(expected);
  assert.ok(error < tolerance, `${result} 의 상대오차가 ${error.toExponential(1)} 입니다.`);
});

// --- power-of-two exponents are exact ---------------------------------------
/** Power-of-two exponents give exact results. */
exact('9 ** 0', 1);
exact('7 ** 1', 7);
exact('3 ** 2', 9);
exact('2 ** 10', 1024);
exact('2 ** 16', 65536);
exact('16 ** 0.5', 4);
exact('16 ** 0.25', 2);
exact('7 ** 2.5', 7 ** 2.5);
exact('5 ** -2', 0.04);
exact('root(16, 2)', 4);
exact('root(16, 4)', 2);
exact('root(2, 2)', Math.SQRT2);

// --- repeating-decimal exponents are near exact after Newton correction ----------
/** Repeating-decimal exponents reach high precision via Newton-Raphson correction. */
close('27 ** (1/3)', 3);
close('1000 ** 0.3', 1000 ** 0.3);
close('2 ** 0.1', 2 ** 0.1);
close('root(27, 3)', 3);
close('root(10, 7)', 10 ** (1 / 7));
close('root(1000000, 3)', 100);
close('5 ** 3.3', 5 ** 3.3);
close('2 ** -0.7', 2 ** -0.7);

test('식이 너무 커지지 않는다', () => {
  /** Binary expansion keeps block count growing with the digit count of the exponent. */
  assert.ok(value('2 ** 10').blocks <= 10, '정수 지수는 이진 전개로 짧아야 합니다.');
  assert.ok(value('27 ** (1/3)').blocks <= 60, '무한소수 지수도 60블록을 넘지 않아야 합니다.');
});

test('다듬기 함수는 작품에 한 번만 생긴다', () => {
  const source = `scene "s":
  object "o":
    when start do
      var a = 27 ** (1/3)
      var b = 10 ** 0.7
      var c = root(5, 3)
    end
  end
end`;
  const { project } = compileProject(source, { path: 'x.tess' });
  assert.equal(project!.functions.length, 1);
  assert.deepEqual(verifyEntryProject(project!), []);
});

test('변수를 밑으로 써도 된다', () => {
  const source = `var 밑 = 0
scene "s":
  object "o":
    when start do
      밑 = 27
      var 답 = 밑 ** (1/3)
    end
  end
end`;
  const result = compileProject(source, { path: 'x.tess' });
  assert.deepEqual(result.errors, []);

  const thread = JSON.parse(result.project!.objects[0].script)[0];
  const run = makeRunner(result.project);
  /** Assumes `get_variable` returns 27. */
  const patched = JSON.parse(JSON.stringify(thread[2].params[1])
    .replaceAll('"get_variable"', '"number"')
    .replace(/"params":\["[a-z0-9]{4}",null\]/g, '"params":["27"]'));
  assert.ok(Math.abs(run(patched) - 3) < 1e-9);
});
