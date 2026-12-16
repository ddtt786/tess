#!/usr/bin/env node
/**
 * @fileoverview tessvm command line: `run` serves a work in the browser, `bench` measures
 * headless fps, `emit` prints the generated JavaScript.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { Vm } from '../runtime/engine.ts';
import { SilentAudioEngine } from '../audio/silent.ts';
import { loadProject } from './load.ts';
import { prepareIntKernel, prepareKernel } from '../kernel/prepare.ts';
import { fingerprint } from '../kernel/plan.ts';
import { serveVm, DEFAULT_PORT } from './server.ts';
import { exportHtml, exportZip, type ExportResult } from './export.ts';

/** Diagnostics shown per grade before the rest are summed up. */
const MAX_DIAGNOSTICS = 8;

const USAGE = `사용법
  tessvm run    <파일.tess|파일.ent>   컴파일해서 브라우저로 실행
  tessvm bench  <파일.tess|파일.ent>   화면 없이 돌려 속도를 잰다
  tessvm emit   <파일.tess|파일.ent>   JIT 가 만든 자바스크립트를 출력
  tessvm check  <파일.tess|파일.ent>   아직 지원하지 않는 블록을 보고한다
  tessvm export <파일.tess|파일.ent>   혼자 도는 한 덩어리로 내보낸다

옵션
  --port <번호>     run 이 쓸 포트 (기본 ${DEFAULT_PORT}, 사용 중이면 빈 포트)
  --quality <배수>  화질 배수 1 · 2 · 4 (기본 1 — 화면 크기와 기기 배율에 맞춘다)
  --fps <값>        틱 속도. 안 주면 작품이 정한 값(project.speed)을 따르고,
                    그것도 없으면 64 로 돕니다 — 엔트리와 같은 규칙입니다.
  --stage <가로x세로> 무대 크기 (기본 480x270 — 엔트리와 같다. 예: --stage 960x540)
  --ticks <횟수>    bench 가 돌릴 프레임 수 (기본 6000)
  --assets <폴더>   모양·소리를 찾을 폴더 (여러 번 지정 가능)
  --keep <폴더>     .ent 를 되돌린 Tess 소스를 남길 폴더
  --no-open         브라우저를 열지 않는다
  --no-stats        무대 아래 프레임 표시를 끈다 (run 만 — 내보낸 페이지에는 없다)
  --start           페이지를 열자마자 작품을 시작한다 (기본은 시작 단추를 눌러야 돈다)
  --boost           부스트 모드를 켠다 (기본은 끔). 엔트리에서 이 값은 렌더러를 고르는
                    스위치이기도 하다 — 끄면 '부스트 모드인가?' 가 거짓이 되고, 채우기와
                    글상자를 캔버스 쪽 규칙으로 그린다
  --no-kernel       숫자 함수를 커널로 내리지 않는다. 기본은 내림 — 프레임을 넘기지
                    않는 숫자 함수를 골라, moonbit 툴체인이 있으면 MoonBit 으로
                    옮겨 wasm 으로 빌드해 돌리고, 없으면 같은 함수를 전용
                    자바스크립트로 돌린다
  --html            export 가 파일 하나로 낸다 — 모듈·작품·모양·소리·커널을 모두
                    글 안에 담고 열릴 때 Blob 으로 되살린다
  --zip             export 가 zip 하나로 낸다 (기본). 풀어서 정적 서버에 올리면 돈다
  --out <경로>      export 가 쓸 파일 이름 (기본은 작품 이름)
  --no-svg          벡터 모양을 그림판으로 그린 사본으로 대신한다
                    (기본은 벡터 — 960x540 을 넘는 모양은 어차피 사본을 쓴다)
                    (그리기는 언제나 WebGL 이고, 이 값만 바뀝니다)`;

interface Options {
  port?: number;
  quality: number;
  fps?: number;
  stageWidth?: number;
  stageHeight?: number;
  ticks: number;
  assets: string[];
  keep?: string;
  open: boolean;
  stats: boolean;
  autoStart: boolean;
  boost: boolean;
  svg: boolean;
  kernel: boolean;
  html: boolean;
  zip: boolean;
  out?: string;
}

function parseArgs(argv: string[]): { options: Options; rest: string[] } {
  const options: Options = {
    quality: 1,
    ticks: 6000,
    assets: [],
    open: true,
    stats: true,
    autoStart: false,
    boost: false,
    svg: true,
    kernel: true,
    html: false,
    zip: false,
  };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--port') options.port = Number(argv[++i]);
    else if (arg === '--quality') options.quality = Number(argv[++i]);
    else if (arg === '--fps') options.fps = Number(argv[++i]);
    else if (arg === '--stage') {
      const [width, height] = String(argv[++i] ?? '').split(/[x×,]/);
      options.stageWidth = Number(width) || undefined;
      options.stageHeight = Number(height) || undefined;
    }
    else if (arg === '--ticks') options.ticks = Number(argv[++i]);
    else if (arg === '--assets') options.assets.push(argv[++i]!);
    else if (arg === '--keep') options.keep = argv[++i];
    else if (arg === '--no-open') options.open = false;
    else if (arg === '--no-stats') options.stats = false;
    else if (arg === '--start') options.autoStart = true;
    else if (arg === '--no-start') options.autoStart = false;
    else if (arg === '--boost') options.boost = true;
    else if (arg === '--no-boost') options.boost = false;
    else if (arg === '--kernel') options.kernel = true;
    else if (arg === '--no-kernel') options.kernel = false;
    else if (arg === '--html') options.html = true;
    else if (arg === '--zip') options.zip = true;
    else if (arg === '--out') options.out = argv[++i];
    else if (arg === '--svg') options.svg = true;
    else if (arg === '--no-svg') options.svg = false;
    else rest.push(arg);
  }
  return { options, rest };
}

async function main(): Promise<number> {
  const { options, rest } = parseArgs(process.argv.slice(2));
  const [command, file] = rest;
  if (!command || !file) {
    console.log(USAGE);
    return command ? 1 : 0;
  }
  if (!fs.existsSync(file)) {
    console.error(`파일을 찾을 수 없습니다: ${file}`);
    return 1;
  }

  const loaded = await loadProject(file, {
    assetDirs: options.assets,
    decompileTo: options.keep,
  });
  if (loaded.decompiledTo) {
    console.log(`${path.basename(file)} → ${path.join(loaded.decompiledTo, 'main.tess')} (되돌린 Tess 소스)`);
  }
  // Warnings and notices carry the blocks that survived a decompile with a
  // dangling name, which is what a run of a restored work needs to see.
  const grades = [
    ['에러', loaded.errors, console.error],
    ['경고', loaded.warnings, console.warn],
    ['주의', loaded.notices, console.log],
  ] as const;
  for (const [grade, items, write] of grades) {
    for (const item of items.slice(0, MAX_DIAGNOSTICS)) {
      write(`  ${grade} ${item.line}:${item.column} ${item.message}`);
    }
    if (items.length > MAX_DIAGNOSTICS) {
      write(`  … ${grade} 외 ${items.length - MAX_DIAGNOSTICS}개`);
    }
  }

  switch (command) {
    case 'run':
      return run(loaded, options);
    case 'bench':
      return bench(loaded, options);
    case 'emit':
      return emit(loaded);
    case 'check':
      return check(loaded, options);
    case 'export':
      return exportWork(loaded, options);
    default:
      console.log(USAGE);
      return 1;
  }
}

type Loaded = Awaited<ReturnType<typeof loadProject>>;

async function run(loaded: Loaded, options: Options): Promise<number> {
  const server = await serveVm({
    project: loaded.project,
    assets: loaded.assets,
    assetDirs: loaded.assetDirs,
    sourceMap: loaded.sourceMap,
    name: loaded.name,
    port: options.port,
    quality: options.quality,
    fps: options.fps,
    stageWidth: options.stageWidth,
    stageHeight: options.stageHeight,
    stats: options.stats,
    autoStart: options.autoStart,
    boost: options.boost,
    svg: options.svg,
    kernel: options.kernel,
  });
  console.log(`${loaded.name} → ${server.url}`);
  console.log(`  오브젝트 ${loaded.project.objects.length} · 장면 ${loaded.project.scenes.length} · 에셋 ${loaded.assets.length}`);
  const built = server.kernel.kernel;
  console.log(built
    ? `  커널   wasm · 함수 ${built.roots}개 · 값 ${built.slots}칸 · ${(built.wasm.byteLength / 1024).toFixed(0)} KB` +
      ` (${built.cached ? '캐시' : `빌드 ${built.ms.toFixed(0)}ms`})`
    : `  커널   javascript — ${server.kernel.reason}`);
  const builtInt = server.intKernel.kernel;
  console.log(builtInt
    ? `  정수커널 wasm · 함수 ${builtInt.roots}개 · ${(builtInt.wasm.byteLength / 1024).toFixed(0)} KB` +
      ` (${builtInt.cached ? '캐시' : `빌드 ${builtInt.ms.toFixed(0)}ms`})`
    : `  정수커널 없음 — ${server.intKernel.reason}`);
  console.log('  Ctrl+C 로 끕니다.');
  if (options.open) {
    openBrowser(server.url);
  }
  await new Promise<void>((resolve) => {
    process.on('SIGINT', () => {
      void server.close().then(resolve);
    });
  });
  return 0;
}

function bench(loaded: Loaded, options: Options): number {
  const prepared = options.kernel
    ? prepareKernel(loaded.project)
    : { kernel: null, reason: '껐습니다 (--no-kernel)' };
  const preparedInt = options.kernel
    ? prepareIntKernel(loaded.project)
    : { kernel: null, reason: '껐습니다 (--no-kernel)' };
  const vm = new Vm({
    renderer: null,
    audio: new SilentAudioEngine(),
    fps: options.fps,
    stageWidth: options.stageWidth,
    stageHeight: options.stageHeight,
    kernel: options.kernel
      ? (plan) =>
          prepared.kernel && fingerprint(plan.source) === prepared.kernel.fingerprint
            ? prepared.kernel.wasm
            : null
      : null,
    intKernel: options.kernel
      ? (plan) =>
          preparedInt.kernel && fingerprint(plan.source) === preparedInt.kernel.fingerprint
            ? preparedInt.kernel.wasm
            : null
      : null,
  });
  const compileStart = performance.now();
  vm.load(loaded.project as never);
  const compileMs = performance.now() - compileStart;

  vm.start();
  // Warm the JIT before measuring.
  for (let i = 0; i < 120; i += 1) {
    vm.tick();
  }
  const start = performance.now();
  for (let i = 0; i < options.ticks; i += 1) {
    vm.tick();
  }
  const elapsed = performance.now() - start;
  const perTick = elapsed / options.ticks;
  console.log(`${loaded.name}`);
  console.log(`  컴파일   ${compileMs.toFixed(1)} ms  (오브젝트 ${vm.targets.length} · ${vm.frameRate}fps)`);
  console.log(`  ${options.ticks} 틱  ${elapsed.toFixed(1)} ms  (틱당 ${perTick.toFixed(4)} ms)`);
  console.log(`  여유     ${(16.67 / perTick).toFixed(0)}× (60fps 한 프레임 예산 대비)`);
  console.log(vm.kernel
    ? `  커널     ${vm.kernel.where} · 함수 ${vm.kernel.roots.size}개 · 실행 ${vm.kernel.stats.runs}회` +
      `${vm.kernel.stats.fallbacks ? ` · 되돌림 ${vm.kernel.stats.fallbacks}회` : ''}` +
      `${prepared.kernel ? '' : ` (wasm 없음 — ${prepared.reason})`}`
    : `  커널     없음 — ${prepared.reason}`);
  console.log(vm.intKernel
    ? `  정수커널 wasm · 함수 ${vm.intKernel.roots.size}개 · 실행 ${vm.intKernel.stats.runs}회` +
      ` · 안에서 ${vm.intKernel.stats.ms.toFixed(0)} ms` +
      `${vm.intKernel.stats.fallbacks ? ` · 되돌림 ${vm.intKernel.stats.fallbacks}회` : ''}` +
      `${vm.intKernel.stats.dropped ? ` · 내려놓음 ${vm.intKernel.stats.dropped}개` : ''}`
    : `  정수커널 없음 — ${preparedInt.reason}`);
  if (vm.errors.length) {
    console.log(`  오류 ${vm.errors.length}건 — 첫 번째: ${vm.errors[0]!.message}`);
  }
  return 0;
}

/** Writes the work out as one zip, one html, or both. */
function exportWork(loaded: Loaded, options: Options): number {
  const shapes: Array<{ suffix: string; make: () => ExportResult }> = [];
  const settings = {
    project: loaded.project,
    assets: loaded.assets,
    name: loaded.name,
    quality: options.quality,
    fps: options.fps,
    stageWidth: options.stageWidth,
    stageHeight: options.stageHeight,
    autoStart: options.autoStart,
    boost: options.boost,
    svg: options.svg,
    kernel: options.kernel,
  };
  if (options.html) shapes.push({ suffix: '.html', make: () => exportHtml(settings) });
  if (options.zip || !options.html) shapes.push({ suffix: '.zip', make: () => exportZip(settings) });

  for (const shape of shapes) {
    const file = fileFor(options.out, loaded.name, shape.suffix, shapes.length > 1);
    const made = shape.make();
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, made.data);
    console.log(`${loaded.name} → ${file} (${(made.data.length / 1024 / 1024).toFixed(2)} MB)`);
    console.log(`  모듈 ${made.modules}개 · 에셋 ${made.assets}개 · 커널 ${made.kernel}`);
  }
  return 0;
}

/** `--out` as given; with both shapes asked for, its extension gives way. */
function fileFor(out: string | undefined, name: string, suffix: string, both: boolean): string {
  if (!out) {
    return `${name}${suffix}`;
  }
  if (!both && path.extname(out)) {
    return out;
  }
  return `${out.replace(/\.(zip|html)$/i, '')}${suffix}`;
}

function emit(loaded: Loaded): number {
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(loaded.project as never);
  process.stdout.write(vm.compiledSource(loaded.project as never));
  return 0;
}

function check(loaded: Loaded, options: Options): number {
  const vm = new Vm({
    renderer: null,
    audio: null,
    kernel: options.kernel ? () => null : null,
  });
  vm.load(loaded.project as never);
  const plan = vm.kernelPlan;
  if (plan?.roots.size) {
    console.log(`${loaded.name}: wasm 으로 내릴 함수 ${plan.roots.size}개 (값 ${plan.size}칸 · 깊이 ${plan.depth})`);
    const why = new Map<string, number>();
    for (const reason of plan.rejected.values()) {
      const kind = reason.startsWith('calls ') ? '부른 함수가 못 감' : reason;
      why.set(kind, (why.get(kind) ?? 0) + 1);
    }
    for (const [reason, count] of [...why.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_DIAGNOSTICS)) {
      console.log(`  못 감 ${String(count).padStart(4)}개  ${reason}`);
    }
  } else {
    console.log(`${loaded.name}: wasm 으로 내릴 함수가 없습니다.`);
  }
  if (!vm.unknownBlocks.size) {
    console.log(`${loaded.name}: 모든 블록을 실행할 수 있습니다.`);
    return 0;
  }
  const rows = [...vm.unknownBlocks.entries()].sort((a, b) => b[1] - a[1]);
  console.log(`${loaded.name}: 아직 실행하지 못하는 블록 ${rows.length}종`);
  for (const [type, count] of rows) {
    console.log(`  ${type.padEnd(38)} ${count}개`);
  }
  return 0;
}

function openBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try {
    spawn(command, [url], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' }).unref();
  } catch {
    // No browser to open; the URL is already printed.
  }
}

process.exitCode = await main();
