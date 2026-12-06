/**
 * Checks CLI commands; `check` verifies the work compiles, not just parses.
 *
 * @example
 * const result = cli('check', 'main.tess');
 * assert.equal(result.code, 1);
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Runs `node index.ts ...` and returns the exit code and output.
 *
 * @example
 * const result = cli('check', 'main.tess');
 */
function cli(...args: string[]) {
  try {
    const stdout = execFileSync('node', [path.join(root, 'packages/cli/index.ts'), ...args], { encoding: 'utf-8' });
    return { code: 0, output: stdout };
  } catch (error) {
    const failure = error as { status: number; stdout?: string; stderr?: string };
    return { code: failure.status, output: (failure.stdout ?? '') + (failure.stderr ?? '') };
  }
}

/**
 * Creates a temporary project folder with the given files.
 *
 * @example
 * const dir = project(t, { 'main.tess': 'scene "s":\nend' });
 */
function project(t: any, files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return dir;
}

test('check 는 문법만 맞으면 통과하는 코드도 컴파일 단계까지 검사한다', (t) => {
  // Valid syntax, but the work has no scene named "없는장면".
  const dir = project(t, {
    'main.tess': `scene "s":
  object "주인공":
    default costume 기본 "a.png" size 10 10
    when start do
      jump "없는장면"
    end
  end
end`,
  });

  const result = cli('check', path.join(dir, 'main.tess'));
  assert.equal(result.code, 1);
  assert.match(result.output, /없는장면/);
  assert.doesNotMatch(result.output, /OK/);
});

test('check 는 useobject 로 불러오는 조각 파일 안까지 검사한다', (t) => {
  // Fragment files are checked only once expanded; parse alone never opens them.
  const dir = project(t, {
    'main.tess': 'scene "s":\n  useobject "objects/주인공.tess"\nend',
    'objects/주인공.tess': `default costume 기본 "a.png" size 10 10

when start do
  jump "없는장면"
end`,
  });

  const result = cli('check', path.join(dir, 'main.tess'));
  assert.equal(result.code, 1);
  // The error points at the fragment file holding the code, not main.tess.
  assert.match(result.output, /주인공\.tess:\d+:\d+/);
  assert.match(result.output, /없는장면/);
});

test('멀쩡한 작품은 check 가 OK 로 통과시킨다', () => {
  const result = cli('check', path.join(root, 'examples/all_blocks.tess'));
  assert.equal(result.code, 0);
  assert.match(result.output, /OK/);
});

test('문법 에러는 그대로 위치와 함께 알려 준다', (t) => {
  const dir = project(t, { 'main.tess': 'object "o":\n  when start do\n    x +=\n' });
  const result = cli('check', path.join(dir, 'main.tess'));
  assert.equal(result.code, 1);
  assert.match(result.output, /main\.tess:\d+:\d+/);
});

// --- lenient run -------------------------------------------------------------
const LOOSE_PROJECT = `scene "s":
  object "주인공":
    default costume 기본 "a.png" size 10 10
    when start do
      jump "없는장면"
      x += 1
    end
  end
end`;

test('build 는 에러가 있어도 그 문장만 빼고 내보낸다', (t) => {
  const dir = project(t, { 'main.tess': LOOSE_PROJECT });
  const outPath = path.join(dir, 'out.json');

  const result = cli('build', path.join(dir, 'main.tess'), '-o', outPath);
  assert.equal(result.code, 0);
  assert.match(result.output, /--strict 를 붙이면 여기서 멈춥니다/);

  // Only the failing jump is dropped; the move_x after it stays.
  const built = JSON.parse(fs.readFileSync(outPath, 'utf-8'));
  const types = JSON.parse(built.objects[0].script)[0].map((block: any) => block.type);
  assert.deepEqual(types, ['when_run_button_click', 'move_x']);
});

test('--strict 는 에러가 있으면 아무것도 내보내지 않는다', (t) => {
  const dir = project(t, { 'main.tess': LOOSE_PROJECT });
  const outPath = path.join(dir, 'out.json');

  const result = cli('build', path.join(dir, 'main.tess'), '-o', outPath, '--strict');
  assert.equal(result.code, 1);
  assert.match(result.output, /내보낼 수 없습니다/);
  assert.equal(fs.existsSync(outPath), false);
});

const MISSING_COSTUME = `scene "s":
  object "주인공":
    default costume 기본 "a.png" size 10 10
    when start do
      costume = "없는모양"
    end
  end
end`;

test('없는 모양은 주의로 알리고 check 를 통과시킨다', (t) => {
  const dir = project(t, { 'main.tess': MISSING_COSTUME });

  const loose = cli('check', path.join(dir, 'main.tess'));
  assert.equal(loose.code, 0);
  assert.match(loose.output, /주의 1개/);
  assert.doesNotMatch(loose.output, /경고 1개/);

  // --strict shows the same as a warning (not an error, so it still passes).
  const strict = cli('check', path.join(dir, 'main.tess'), '--strict');
  assert.equal(strict.code, 0);
  assert.match(strict.output, /경고 1개/);
  assert.doesNotMatch(strict.output, /주의 1개/);
});
