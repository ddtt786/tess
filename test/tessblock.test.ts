import test from 'node:test';
import assert from 'node:assert/strict';
import { needsDisplayName, safeIdent, uniqueIdent } from '../packages/tessblock/src/codegen/ident.ts';
import { num, numOrQuote, quote } from '../packages/tessblock/src/codegen/quote.ts';
import { Order } from '../packages/tessblock/src/codegen/order.ts';
import { specsOf } from '../packages/tessblock/src/blocks/spec.ts';
import { EXPANSION_BLOCKS } from '../packages/core/src/expansion.ts';
import { compileProject } from '../packages/compiler/src/index.ts';
import '../packages/tessblock/src/blocks/catalog/expansion.ts';
import '../packages/tessblock/src/blocks/catalog/judge.ts';

test('tessblock - 이름을 Tess 식별자로 옮긴다', () => {
  assert.equal(safeIdent('점수'), '점수');
  assert.equal(safeIdent('내 점수'), '내_점수');
  assert.equal(safeIdent('2단계'), '_2단계');
  assert.equal(safeIdent(''), '이름');
  // Keywords and builtin names get a suffix so they are not shadowed.
  assert.equal(safeIdent('repeat'), 'repeat_');
  assert.equal(safeIdent('answer'), 'answer_');
  assert.equal(needsDisplayName('내 점수'), true);
  assert.equal(needsDisplayName('점수'), false);
});

test('tessblock - 같은 이름끼리 겹치지 않게 번호를 붙인다', () => {
  const taken = new Set<string>();
  assert.equal(uniqueIdent('내 점수', taken), '내_점수');
  assert.equal(uniqueIdent('내-점수', taken), '내_점수_2');
  assert.equal(uniqueIdent('내 점수', taken), '내_점수_3');
});

test('tessblock - 리터럴을 Tess 표기로 쓴다', () => {
  assert.equal(quote('안녕 "엔트리"'), '"안녕 \\"엔트리\\""');
  assert.equal(quote('줄\n바꿈'), '"줄\\n바꿈"');
  assert.equal(num(10), '10');
  assert.equal(num(1.5), '1.5');
  assert.equal(num(Number.NaN), '0');
  assert.equal(numOrQuote('12'), '12');
  assert.equal(numOrQuote('열둘'), '"열둘"');
});

test('tessblock - 우선순위 사다리가 Tess 문법 순서와 같다', () => {
  assert.ok(Order.ATOMIC < Order.UNARY);
  assert.ok(Order.POW < Order.MUL);
  assert.ok(Order.MUL < Order.ADD);
  assert.ok(Order.ADD < Order.COMPARE);
  assert.ok(Order.COMPARE < Order.NOT);
  assert.ok(Order.NOT < Order.AND);
  assert.ok(Order.AND < Order.OR);
  assert.ok(Order.OR < Order.NONE);
});

test('tessblock - 확장 블록이 컴파일러 표와 같은 칸을 가진다', () => {
  const specs = specsOf('expansion');
  assert.equal(specs.length, Object.keys(EXPANSION_BLOCKS).length);
  for (const spec of specs) {
    const name = spec.type.replace(/^ext_/, '');
    const definition = EXPANSION_BLOCKS[name as keyof typeof EXPANSION_BLOCKS];
    assert.ok(definition, `${name} 은 확장 표에 없다`);
    // Value slots are sockets and choice slots are fields, as the compiler expects.
    const slots = spec.args.map((arg) => (arg.type === 'value' ? 'value' : 'field'));
    assert.deepEqual(slots, definition.slots, name);
    assert.equal(spec.shape, definition.kind, name);
    assert.equal(spec.message.match(/%\d+/g)?.length ?? 0, definition.slots.length, name);
  }
});

test('tessblock - 확장 블록이 쓴 글이 그대로 컴파일된다', () => {
  const lines = specsOf('expansion').map((spec) => {
    const args: Record<string, string> = {};
    for (const arg of spec.args) {
      // Value slots take an expression; choice slots take the chosen text as is.
      if (arg.type === 'value') args[arg.name] = arg.fallback;
      else if (arg.type === 'dropdown') args[arg.name] = arg.options[0]![1];
      else if (arg.type === 'text') args[arg.name] = arg.value;
    }
    const code = spec.code(args, null as never, null as never);
    const call = Array.isArray(code) ? code[0] : code;
    if (spec.shape === 'statement') return `      ${call}`;
    return spec.shape === 'boolean' ? `      if ${call}:\n        say "y"\n      end` : `      say ${call}`;
  });
  const source = `project:\n  title "확장"\nend\n\nobject "엔트리":\n  when start do\n${lines.join('\n')}\n  end\nend\n`;
  const result = compileProject(source);
  assert.deepEqual(result.errors.map((error) => error.message), []);
  assert.deepEqual(result.project?.expansionBlocks?.slice().sort(), [
    'behaviorConductDisaster', 'behaviorConductLifeSafety', 'disasterAlert',
    'emergencyActionGuidelines', 'festival', 'weather',
  ]);
  assert.deepEqual(result.project?.aiUtilizeBlocks?.slice().sort(), ['audio', 'translate']);
});

test('tessblock - judge_type 블록이 엔트리의 <( ) 이가 [한글/숫자/영어] 인가> 블록으로 동작한다', () => {
  const specs = specsOf('judge');
  const judgeType = specs.find((s) => s.type === 'judge_type');
  assert.ok(judgeType, 'judge_type 블록이 있어야 한다');
  assert.equal(judgeType.message, '%1 이(가) %2 인가?');
  const typeArg = judgeType.args.find((a) => a.name === 'TYPE');
  assert.ok(typeArg && typeArg.type === 'dropdown');
  assert.deepEqual(typeArg.options, [['한글', 'ko'], ['숫자', 'number'], ['영어', 'en']]);

  // Code generation for each option.
  const [codeKo] = judgeType.code({ VALUE: '10', TYPE: 'ko' }, null as never, null as never) as [string, number];
  assert.equal(codeKo, 'type(10) == "ko"');
  const [codeNum] = judgeType.code({ VALUE: '10', TYPE: 'number' }, null as never, null as never) as [string, number];
  assert.equal(codeNum, 'type(10) == "number"');
  const [codeEn] = judgeType.code({ VALUE: '10', TYPE: 'en' }, null as never, null as never) as [string, number];
  assert.equal(codeEn, 'type(10) == "en"');
});
