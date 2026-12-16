#!/usr/bin/env node
/**
 * @fileoverview Measures the fast paths (`VmOptions.fastPaths`) against the plain
 * path in one process: built-in Tess programs, then whole works.
 *
 *   node packages/tessvm/bench/fast-paths.ts [--rounds 7] [--ticks 600] [--micro|--works] [--json] [파일.ent|파일.tess ...]
 *
 * Each pair runs the same work on two VMs that differ only in `fastPaths`, with
 * the same seeded random numbers and a fixed clock, taking turns so that load
 * on the machine falls on both alike. With no files given, works in
 * `examples/ent` listed in `DEFAULT_WORKS` are used when present.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compileProject } from '@tess/compiler';
import { Vm } from '../src/runtime/engine.ts';
import { SilentAudioEngine } from '../src/audio/silent.ts';
import { loadProject } from '../src/node/load.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Works that keep computing without input; most other examples sit idle on a title screen. */
const DEFAULT_WORKS = [
  'storymaker',
  '6af09f35b3c3c1ae0329765f',
  'racing',
  '3D portal',
  'redred',
  'wan',
  'bulwan',
  'pen_fill',
  'physics',
  'chess',
];
const SEED = 777;
const CLOCK = 1765800000000;
const BLOCK = 50;
const WARMUP = 60;
const MICRO_TICK_LIMIT = 100000;

// ---------------------------------------------------------------------------
//  Determinism
// ---------------------------------------------------------------------------
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RealDate = Date;
let clock = CLOCK;
/** `Date` whose current time is `clock`, so works reading the date run alike. */
class FixedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length) super(...(args as [number]));
    else super(clock);
  }
  static override now(): number {
    return clock;
  }
}

interface Lane {
  vm: Vm;
  random: () => number;
  ms: number;
  worst: number;
}

function lane(project: unknown, fastPaths: boolean): Lane {
  const vm = new Vm({ renderer: null, audio: new SilentAudioEngine(), fastPaths, kernel: null });
  vm.load(project as never);
  return { vm, random: seeded(SEED), ms: 0, worst: 0 };
}

/** Runs `count` ticks on one lane with its own random numbers, timing each. */
function run(entry: Lane, count: number, first: number, timed: boolean): void {
  const real = Math.random;
  Math.random = entry.random;
  try {
    for (let i = 0; i < count; i += 1) {
      clock = CLOCK + Math.round(((first + i) * 1000) / 60);
      const began = performance.now();
      entry.vm.tick();
      const spent = performance.now() - began;
      if (timed) {
        entry.ms += spent;
        if (spent > entry.worst) entry.worst = spent;
      }
    }
  } finally {
    Math.random = real;
  }
}

/** Variables and lists, to check both lanes ended in the same state. */
function state(vm: Vm): string {
  return JSON.stringify(vm.variables.map((variable) => [
    variable.name,
    variable.getValue(),
    variable.isList ? variable.array.map((item) => item.data) : null,
  ]));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

// ---------------------------------------------------------------------------
//  Built-in programs
// ---------------------------------------------------------------------------
interface Micro {
  name: string;
  /** What the fast paths change for this program. */
  note: string;
  source: string;
}

/** A work whose start runs `body` once and then sets `done`; loops end with `skip` so nothing waits a frame. */
const program = (globals: string, functions: string, body: string) => `var done = 0
${globals}
${functions}
scene "s":
  object "o":
    when start do
${body.split('\n').map((line) => `      ${line}`).join('\n')}
      done = 1
    end
  end
end`;

const MICRO: Micro[] = [
  {
    name: '전역 변수 곱셈-누적',
    note: '전역 변수 바로 읽기·쓰기, 정수 덧셈 지름길',
    source: program('var acc = 0\nvar a = 3\nvar b = 7', `
function 돌리기(n):
  var i = 0
  while (i < n):
    i += 1
    acc = acc + a * b
    skip
  end
end`, '돌리기(3000000)'),
  },
  {
    name: '리스트 내적',
    note: '리스트를 값 그대로(pack), 숫자 위치 바로 읽기',
    source: program('var acc = 0\nlist A = []\nlist B = []', `
function 채우기(n):
  var i = 0
  while (i < n):
    i += 1
    in A add (i % 13)
    in B add (i % 7)
    skip
  end
end

function 내적(n):
  var j = 0
  while (j < n):
    j += 1
    acc = acc + A[j] * B[j]
    skip
  end
end

function 돌리기(r):
  var k = 0
  while (k < r):
    k += 1
    내적(1024)
    skip
  end
end`, '채우기(1024)\n돌리기(2000)'),
  },
  {
    name: '작은 함수 호출',
    note: '제너레이터 대신 일반 함수로 부르기',
    source: program('var acc = 0', `
function 더하기(x, y):
  var t = 0
  t = x + y
  return t
end

function 돌리기(n):
  var i = 0
  while (i < n):
    i += 1
    acc = 더하기(acc, 1)
    skip
  end
end`, '돌리기(1000000)'),
  },
  {
    name: '소수 계산',
    note: '엔트리와 같은 10진 산술을 문자열 없이(decimal.ts)',
    source: program('var x = 0\nvar y = 1', `
function 돌리기(n):
  var i = 0
  while (i < n):
    i += 1
    x = x + 0.1
    y = y * 1.001 - 0.001
    skip
  end
end`, '돌리기(1000000)'),
  },
  {
    name: '비교와 분기',
    note: '숫자끼리 비교는 자바스크립트 비교로',
    source: program('var hits = 0', `
function 돌리기(n):
  var i = 0
  while (i < n):
    i += 1
    if ((i % 3) == 0):
      hits += 1
    end
    if (i > 500000):
      hits += 1
    end
    skip
  end
end`, '돌리기(2000000)'),
  },
  {
    name: '되부름 (일반 함수 대상 아님)',
    note: '되부르는 함수는 제너레이터로 남음 — 지역 변수·비교만 빨라짐',
    source: program('var result = 0', `
function 피보(n):
  var t = 0
  if (n < 2):
    t = n
  else:
    t = 피보(n - 1) + 피보(n - 2)
  end
  return t
end`, 'result = 피보(24)'),
  },
];

interface Row {
  name: string;
  note?: string;
  plainMs: number;
  fastMs: number;
  /** Worst single tick, works only. */
  plainWorst?: number;
  fastWorst?: number;
  ticks?: number;
  same: boolean;
}

function benchMicro(micro: Micro, rounds: number): Row {
  const compiled = compileProject(micro.source, { path: 'bench.tess' });
  if (!compiled.project) throw new Error(`${micro.name}: ${compiled.errors[0]?.message ?? '컴파일 실패'}`);
  const times = { plain: [] as number[], fast: [] as number[] };
  const states = new Set<string>();
  // One warm-up round, then `rounds` rounds taking turns which goes first.
  for (let round = 0; round <= rounds; round += 1) {
    const order = round % 2 ? [true, false] : [false, true];
    for (const fastPaths of order) {
      const entry = lane(compiled.project, fastPaths);
      entry.vm.start();
      const done = entry.vm.variables.find((variable) => variable.name === 'done')!;
      let ticks = 0;
      while (done.getValue() != 1 && ticks < MICRO_TICK_LIMIT) {
        run(entry, 1, ticks, true);
        ticks += 1;
      }
      if (round > 0) (fastPaths ? times.fast : times.plain).push(entry.ms);
      states.add(state(entry.vm));
    }
  }
  return { name: micro.name, note: micro.note, plainMs: median(times.plain), fastMs: median(times.fast), same: states.size === 1 };
}

// ---------------------------------------------------------------------------
//  Works
// ---------------------------------------------------------------------------
async function benchWork(file: string, ticks: number): Promise<Row> {
  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'tessvm-bench-'));
  try {
    const loaded = await loadProject(file, { decompileTo: unpacked });
    const lanes = [lane(loaded.project, false), lane(loaded.project, true)];
    for (const entry of lanes) entry.vm.start();
    for (const entry of lanes) run(entry, WARMUP, 0, false);
    for (let at = 0, block = 0; at < ticks; at += BLOCK, block += 1) {
      const count = Math.min(BLOCK, ticks - at);
      for (const entry of block % 2 ? [...lanes].reverse() : lanes) run(entry, count, WARMUP + at, true);
    }
    const [plain, fast] = lanes as [Lane, Lane];
    return {
      name: loaded.name,
      plainMs: plain.ms / ticks,
      fastMs: fast.ms / ticks,
      plainWorst: plain.worst,
      fastWorst: fast.worst,
      ticks,
      same: state(plain.vm) === state(fast.vm),
    };
  } finally {
    fs.rmSync(unpacked, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
//  Report
// ---------------------------------------------------------------------------
const ms = (value: number) => (value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2));
const speedup = (row: Row) => `${(row.plainMs / row.fastMs).toFixed(2)}×`;
const cells = (c: string) => (c.charCodeAt(0) > 0x2e80 ? 2 : 1);
const pad = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - [...text].reduce((n, c) => n + cells(c), 0)));
/** Cuts `text` to at most `width` terminal cells. */
function clip(text: string, width: number): string {
  let used = 0;
  let out = '';
  for (const c of text) {
    if ((used += cells(c)) > width) break;
    out += c;
  }
  return out;
}

function printMicro(rows: Row[]): void {
  console.log('\n내장 프로그램 (시작부터 끝날 때까지, 중앙값 ms)');
  console.log(`  ${pad('', 30)} ${pad('예전', 9)} ${pad('빠른 경로', 10)} 배속   결과`);
  for (const row of rows) {
    console.log(`  ${pad(row.name, 30)} ${pad(ms(row.plainMs), 9)} ${pad(ms(row.fastMs), 10)} ${pad(speedup(row), 6)} ${row.same ? '같음' : '다름!'}`);
    console.log(`  ${pad('', 30)} └ ${row.note}`);
  }
}

function printWorks(rows: Row[]): void {
  if (!rows.length) return;
  console.log(`\n작품 (틱당 평균 ms · 최악 틱 ms, 빠른 경로는 강제로 켬)`);
  console.log(`  ${pad('', 22)} ${pad('예전', 16)} ${pad('빠른 경로', 16)} 배속   결과`);
  for (const row of rows) {
    const plain = `${ms(row.plainMs)} · ${ms(row.plainWorst!)}`;
    const fast = `${ms(row.fastMs)} · ${ms(row.fastWorst!)}`;
    console.log(`  ${pad(clip(row.name, 20), 22)} ${pad(plain, 16)} ${pad(fast, 16)} ${pad(speedup(row), 6)} ${row.same ? '같음' : '다름 — 긴 소수를 엔트리처럼 정확히 계산했거나, 천만 바퀴 넘는 반복에서 예전 경로만 한 프레임 쉬는 작품인지 확인(AI_TESSVM 23절)'}`);
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      rounds: { type: 'string', default: '7' },
      ticks: { type: 'string', default: '600' },
      micro: { type: 'boolean', default: false },
      works: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const rounds = Number(values.rounds);
  const ticks = Number(values.ticks);
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error('--rounds 는 1 이상의 정수여야 합니다');
  if (!Number.isInteger(ticks) || ticks < 1) throw new Error('--ticks 는 1 이상의 정수여야 합니다');

  (globalThis as { Date: DateConstructor }).Date = FixedDate as DateConstructor;
  const quiet = !values.json;
  if (quiet) console.log(`tessvm 빠른 경로 벤치 — node ${process.version}, ${os.cpus()[0]?.model ?? ''}`);

  const microRows: Row[] = [];
  for (const micro of values.works ? [] : MICRO) {
    microRows.push(benchMicro(micro, rounds));
  }
  if (quiet && microRows.length) printMicro(microRows);

  const files = values.micro
    ? []
    : positionals.length
      ? positionals
      : DEFAULT_WORKS.map((name) => path.join(ROOT, 'examples/ent', `${name}.ent`)).filter((file) => fs.existsSync(file));
  const workRows: Row[] = [];
  for (const file of files) {
    try {
      workRows.push(await benchWork(file, ticks));
    } catch (error) {
      console.error(`${path.basename(file)}: ${(error as Error).message}`);
    }
  }
  if (quiet) printWorks(workRows);
  if (values.json) console.log(JSON.stringify({ micro: microRows, works: workRows }, null, 2));
}

await main();
