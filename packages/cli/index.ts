/**
 * @fileoverview Tess command line: compile, check and serve works.
 *
 * @example
 * // syntax and semantic check (includes a compile)
 * node index.ts check examples/tour.tess
 *
 * // compile to an Entry work
 * node index.ts build examples/all_blocks.tess -o build/blocks.ent
 * node index.ts build examples/all_blocks.tess -o build/project.json
 */
export { parse, parseOrThrow, check, validate } from "@tess/parser";
export {
  compileProject,
  createCompileCache,
  makeEntryBundle,
  makeTar,
  verifyEntryProject,
} from "@tess/compiler";
export { serveProject } from "@tess/player";
export { decompileEnt, decompileProject } from "@tess/decompiler";
export * as builtins from "@tess/core/builtins";

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type {
  AssetFile,
  CompileCache,
  CompileOptions,
  EntryProject,
  SourceMap,
} from "@tess/compiler";
import type { RunningServer as EntryServer } from "@tess/player";
import type { RunningServer as VmServer } from "@tess/vm";

/** Both runners behind one server: `run` uses tessvm, `--entry` the Entry runner; watch/reload need not tell them apart. */
type RunningServer = (EntryServer | VmServer) & {
  update(next: {
    project: EntryProject;
    assets?: AssetFile[];
    sourceMap?: SourceMap;
  }): void;
};

/** Everything the command line can set. */
interface CliOptions {
  assets: string[];
  out?: string;
  name?: string;
  port?: number;
  noOpen?: boolean;
  noReload?: boolean;
  boost?: boolean;
  /** Runs `run` on the Entry runner (entryjs) instead of tessvm. */
  entry?: boolean;
  /** tessvm sharpness, stage size and tick rate. */
  quality?: number;
  stage?: { width: number; height: number };
  fps?: number;
  warnings?: boolean;
  sizes?: boolean;
  keepSvg?: boolean;
  strict?: boolean;
  /** Shared between rebuilds so a watch only re-parses what changed. */
  cache?: CompileCache;
}
import { spawn } from "node:child_process";
import { parse } from "@tess/parser";
import {
  compileProject,
  createCompileCache,
  makeEntryBundle,
} from "@tess/compiler";
import { serveProject } from "@tess/player";
import { serveVm } from "@tess/vm";
import * as out from "./src/output.ts";

const USAGE = `사용법
  node index.ts check      <파일.tess>          문법 및 의미 검사 (컴파일 테스트 포함)
  node index.ts build      <파일.tess> [-o 출력] 엔트리 작품으로 컴파일
  node index.ts run        <파일.tess>          컴파일 후 브라우저에서 실행 (tessvm)
  node index.ts ast        <파일.tess>          AST 구조 출력
  node index.ts decompile  <파일.ent> [-o 폴더]  기존 엔트리 작품을 Tess 소스로 디컴파일

옵션
  -o, --out <경로>   출력 파일 또는 폴더를 지정합니다.
                     - build 명령 시: 확장자가 .json이면 project.json으로,
                       .ent이면 tar 묶음으로 저장합니다.
                     - decompile 명령 시: 폴더를 생성하여 main.tess와 에셋을 저장합니다.
                       (기본값: <파일 이름>_tess/)
  --assets <폴더>    모양 및 소리 파일을 검색할 폴더를 지정합니다. (여러 번 지정 가능)
  --name <이름>      작품 이름을 지정합니다. (기본값: project 블록의 title)
  --port <번호>      run 명령 시 사용할 포트 번호를 지정합니다.
                     (기본값: tessvm 2014 · 엔트리 실행기 2013,
                      사용 중인 경우 빈 포트 자동 할당)
  --no-open          run 명령 시 브라우저를 자동으로 열지 않도록 설정합니다.
  --no-reload        run 명령 시 소스가 변경되어도 자동 새로고침을 하지 않습니다.
  --entry            run 명령을 엔트리 실행기(entryjs)로 돌립니다.
                     (기본값은 tessvm 입니다 — 같은 규칙으로 훨씬 빠르게 돕니다.)
  --quality <배수>   run 명령 시 화질 배수 1 · 2 · 4 (tessvm 전용, 기본 1)
  --stage <가로x세로> run 명령 시 무대 크기 (tessvm 전용, 기본 480x270)
  --fps <값>         run 명령 시 틱 속도 (tessvm 전용, 기본은 작품이 정한 speed)
  --boost            엔트리 실행기(--entry)를 WebGL 렌더러로 돌립니다.
                     tessvm 은 늘 WebGL 이라 '부스트 모드인가?' 가 언제나 참이고,
                     이 옵션과 상관이 없습니다. (build 명령에는 적용되지 않습니다.)
  --strict           느슨한 실행을 끕니다. 컴파일 에러가 하나라도 있으면 build/run을
                     중단하고, '주의'로 알리던 것을 '경고'로 올려서 보여줍니다.
                     (기본값은 느슨한 실행입니다 — 에러가 난 문장만 빼고 진행합니다.)
  --warnings         decompile 명령 시 변환하지 못한 부분을 콘솔에 출력하여 알려줍니다.
                     (기본적으로는 소스 내에 '# [decompile]' 주석으로만 남깁니다.)
  --sizes            decompile 명령 시 모든 모양(costume)에 'size 가로 세로' 속성을 명시합니다.
                     (기본적으로 글상자를 제외한 모양 크기는 이미지 파일 자체의 크기를 따릅니다.)
  --keep-svg         decompile 명령 시 SVG 모양을 PNG로 대체하지 않고 원본 그대로 유지합니다.`;

function parseArgs(argv: string[]) {
  const options: CliOptions = { assets: [] };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-o" || arg === "--out") options.out = argv[++i];
    else if (arg === "--assets") options.assets.push(argv[++i]!);
    else if (arg === "--name") options.name = argv[++i];
    else if (arg === "--port") options.port = Number(argv[++i]);
    else if (arg === "--no-open") options.noOpen = true;
    else if (arg === "--no-reload") options.noReload = true;
    else if (arg === "--boost") options.boost = true;
    else if (arg === "--entry") options.entry = true;
    else if (arg === "--quality") options.quality = Number(argv[++i]);
    else if (arg === "--fps") options.fps = Number(argv[++i]);
    else if (arg === "--stage") {
      const [width, height] = String(argv[++i] ?? "").split(/[x×,]/);
      if (Number(width) && Number(height)) {
        options.stage = { width: Number(width), height: Number(height) };
      }
    }
    else if (arg === "--warnings") options.warnings = true;
    else if (arg === "--sizes") options.sizes = true;
    else if (arg === "--keep-svg") options.keepSvg = true;
    else if (arg === "--strict") options.strict = true;
    else rest.push(arg!);
  }
  return { options, rest };
}

/** Compiles fully like build and discards the result; files brought in by use are checked too. */
function runCheck(file: string, options: CliOptions = { assets: [] }): number {
  const source = fs.readFileSync(file, "utf-8");
  const label = path.basename(file);
  const assetDirs = assetDirsFor(file, options);

  out.begin("check", file);
  const result = compileProject(source, {
    path: file,
    assetDirs,
    name: options.name,
    strict: options.strict,
    cache: options.cache,
    onPhase: out.step,
  });
  out.report(label, result.errors, "에러");
  out.report(label, result.warnings, "경고");
  out.report(label, result.notices, "주의");

  if (!result.ok) {
    out.outro(out.red(`${label}: 에러 ${result.errors.length}개`));
    return 1;
  }
  out.outro(`${out.green("OK")}  ${label}`);
  return 0;
}

/** Asset folder; next to the source file without --assets. */
function assetDirsFor(file: string, options: CliOptions): string[] {
  return (options.assets?.length ?? 0) > 0
    ? options.assets.map((dir) => path.resolve(dir))
    : [path.dirname(path.resolve(file))];
}

function runAst(file: string): number {
  const source = fs.readFileSync(file, "utf-8");
  const result = parse(source);
  if (!result.ok) {
    out.report(path.basename(file), result.errors, "에러");
    return 1;
  }
  // The AST is for other tools, so it is printed as is.
  console.log(JSON.stringify(result.ast, null, 2));
  return 0;
}

async function runBuild(file: string, options: CliOptions): Promise<number> {
  const source = fs.readFileSync(file, "utf-8");
  const label = path.basename(file);
  const assetDirs = assetDirsFor(file, options);

  out.begin("build", file);
  const result = compileProject(source, {
    path: file,
    assetDirs,
    name: options.name,
    strict: options.strict,
    cache: options.cache,
    onPhase: out.step,
  });
  out.report(label, result.warnings, "경고");
  out.report(label, result.notices, "주의");
  if (!result.ok) {
    out.report(label, result.errors, "에러");
    // A syntax error leaves no project (null), so a lenient run has nothing to emit.
    if (options.strict || !result.project) {
      out.outro(
        out.red(
          `${label}: 에러 ${result.errors.length}개로 인해 내보낼 수 없습니다.`,
        ),
      );
      return 1;
    }
    out.log.warn(
      `에러 ${result.errors.length}개가 난 문장을 빼고 내보냅니다. `
        + `--strict 를 붙이면 여기서 멈춥니다.`,
    );
  }

  const outPath = options.out ?? `${file.replace(/\.tess$/, "")}.ent`;
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });

  const asJson = outPath.endsWith(".json");
  const spin = out.working(
    asJson ? "작품 내보내는 중" : "작품 묶는 중 (모양 미리보기까지)",
  );
  try {
    fs.writeFileSync(
      outPath,
      asJson
        ? JSON.stringify(result.project, null, 2)
        : await makeEntryBundle(result.project!, result.assets),
    );
  } catch (error) {
    spin.fail(`내보내지 못했습니다: ${(error as Error).message}`);
    out.outro(out.red(`${label}: 실패`));
    return 1;
  }
  spin.done(asJson ? "파일 쓰기" : "묶기 · 파일 쓰기");

  const project = result.project!;
  const blocks = project.objects.reduce(
    (sum: number, o) => sum + countBlocks(JSON.parse(o.script)),
    0,
  );
  out.note(
    out.details([
      ["장면", String(project.scenes.length)],
      ["오브젝트", String(project.objects.length)],
      ["변수", String(project.variables.length)],
      ["신호", String(project.messages.length)],
      ["함수", String(project.functions.length)],
      ["블록", String(blocks)],
    ]),
    "요약",
  );
  out.outro(`${out.green("완료")}  ${label} ${out.dim("->")} ${outPath}`);
  return 0;
}

/**
 * Opens the server for a work: tessvm by default, the Entry runner with `--entry`.
 * Both take the same compile result and debug panel; only the runner differs.
 */
function openServer(
  file: string,
  options: CliOptions,
  result: { project: EntryProject | null; assets: AssetFile[]; sourceMap?: SourceMap },
  reload: boolean,
): Promise<RunningServer> {
  const assetDirs = assetDirsFor(file, options);
  const shared = {
    project: result.project!,
    assets: result.assets,
    assetDirs,
    name: result.project!.name,
    port: options.port,
    reload,
    sourceMap: result.sourceMap,
    boost: options.boost,
  };
  if (options.entry) {
    return serveProject({ ...shared, cwd: path.dirname(path.resolve(file)) });
  }
  return serveVm({
    ...shared,
    quality: options.quality,
    fps: options.fps,
    stageWidth: options.stage?.width,
    stageHeight: options.stage?.height,
  });
}

/** Compiles and opens in the browser. */
async function runProject(
  file: string,
  options: CliOptions,
): Promise<number | null> {
  const source = fs.readFileSync(file, "utf-8");
  const label = path.basename(file);
  const assetDirs = assetDirsFor(file, options);

  out.begin("run", file);
  const result = compileProject(source, {
    path: file,
    assetDirs,
    name: options.name,
    strict: options.strict,
    cache: options.cache,
    onPhase: out.step,
  });
  out.report(label, result.warnings, "경고");
  out.report(label, result.notices, "주의");
  if (!result.ok) {
    out.report(label, result.errors, "에러");
    if (options.strict || !result.project) {
      out.outro(
        out.red(
          `${label}: 에러 ${result.errors.length}개로 인해 실행할 수 없습니다.`,
        ),
      );
      return 1;
    }
    out.log.warn(
      `에러 ${result.errors.length}개가 난 문장을 빼고 실행합니다. `
        + `--strict 를 붙이면 여기서 멈춥니다.`,
    );
  }

  const reload = !options.noReload;
  const spin = out.working("서버 여는 중");
  const server = await openServer(file, options, result, reload);

  spin.done("서버 준비");

  const rows: Array<[string, string]> = [
    ["주소", out.cyan(server.url)],
    ["실행기", server.runtime],
    [
      "새로고침",
      reload ? "켜짐  " + out.dim("--no-reload 로 끌 수 있습니다") : "꺼짐",
    ],
  ];
  // Boost switches renderers only in the Entry runner; tessvm is always WebGL, so there is nothing to report.
  if (options.boost && options.entry) {
    rows.push(["부스트", "켜짐  " + out.dim("WebGL 렌더러")]);
  }
  out.note(out.details(rows), "실행 중");

  out.outro(out.dim("Ctrl+C 로 끕니다."));
  if (!options.noOpen) openBrowser(server.url);

  const stopWatching = reload
    ? watchAndReload(file, options, assetDirs, label, server)
    : null;

  process.on("SIGINT", () => {
    stopWatching?.();
    // Force exit if the server does not close shortly (e.g. sockets left open), so Ctrl+C never looks stuck.
    const forceExit = setTimeout(() => process.exit(0), 2000);
    forceExit.unref();
    server.close().then(() => process.exit(0));
  });
  return null; // keeps the process alive while the server runs
}

/**
 * Watches source and asset folders and recompiles into the server on change.
 *
 * Rebuilds share one compile cache, so an edit only re-parses the files it
 * touched — the rest of the `use` graph is reused from the previous build.
 */
function watchAndReload(
  file: string,
  options: CliOptions,
  assetDirs: string[],
  label: string,
  server: RunningServer,
) {
  const watchDirs = new Set([path.dirname(path.resolve(file)), ...assetDirs]);
  const cache = options.cache ?? createCompileCache();
  let timer: NodeJS.Timeout | null = null;

  const rebuild = () => {
    try {
      const source = fs.readFileSync(file, "utf-8");
      const before = cache.parsed;
      const started = Date.now();
      const result = compileProject(source, {
        path: file,
        assetDirs,
        name: options.name,
        strict: options.strict,
        cache,
      });
      out.report(label, result.warnings, "경고");
      out.report(label, result.notices, "주의");
      if (!result.ok) {
        out.report(label, result.errors, "에러");
        if (options.strict || !result.project) {
          out.log.warn("다시 불러오기 실패 — 이전 버전을 계속 보여줍니다.");
          return;
        }
        out.log.warn(
          `에러 ${result.errors.length}개가 난 문장을 빼고 반영합니다.`,
        );
      }
      // The guard above returned for every case that leaves `project` unset.
      server.update({
        project: result.project!,
        assets: result.assets,
        sourceMap: result.sourceMap,
      });
      const parsed = cache.parsed - before;
      out.log.success(
        `${out.green("다시 불러왔습니다")}  ` +
          out.dim(`파일 ${parsed}개 · ${out.duration(Date.now() - started)}`),
      );
    } catch (error) {
      out.log.error(`다시 불러오기 실패 — ${(error as Error).message}`);
    }
  };

  const onChange = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(rebuild, 150);
  };

  // Object fragments live under objects/<scene>/, so a non-recursive watch never
  // fires for the files that are edited most.
  const watchers: fs.FSWatcher[] = [];
  for (const dir of watchDirs) {
    try {
      watchers.push(fs.watch(dir, { recursive: true }, onChange));
    } catch {
      try {
        watchers.push(fs.watch(dir, onChange)); // where recursive is unsupported
      } catch {
        // Unwatchable folders (e.g. missing ones) are skipped quietly.
      }
    }
  }
  return () => {
    if (timer) clearTimeout(timer);
    watchers.forEach((watcher) => watcher.close());
  };
}

/** Opens a web browser, silently skipping when it cannot. */
function openBrowser(url: string) {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "start"
        : "xdg-open";
  try {
    const child = spawn(command, [url], {
      stdio: "ignore",
      detached: true,
      shell: process.platform === "win32",
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The url is printed already, so failing to open is fine.
  }
}

function countBlocks(node: any): number {
  if (Array.isArray(node))
    return node.reduce((sum, item) => sum + countBlocks(item), 0);
  if (!node || typeof node !== "object" || !node.type) return 0;
  return (
    1 + countBlocks(node.params ?? []) + countBlocks(node.statements ?? [])
  );
}

/**
 * Shows decompile warnings and notes; they also stay as '# [decompile]' comments in the source,
 * so the full list appears only with --warnings.
 */
function showDecompileNotes(
  warnings: string[],
  notices: string[],
  options: CliOptions,
) {
  if (warnings.length + notices.length === 0) return;
  if (!options.warnings) {
    out.log.info(out.dim("--warnings 를 붙이면 모든 경고와 주의를 볼 수 있습니다."));
    return;
  }
  const listOf = (items: string[], paint: (text: unknown) => string) => {
    const shown = items.slice(0, 20);
    const more = items.length - shown.length;
    return [...shown.map(paint), ...(more > 0 ? [out.dim(`… 외 ${more}개`)] : [])]
      .join("\n");
  };
  if (warnings.length > 0) out.log.warn(listOf(warnings, String));
  if (notices.length > 0) {
    out.log.message(listOf(notices, out.grey), { symbol: out.dim("·") });
  }
}

/** Decompiles an existing .ent to Tess source. */
async function runDecompile(
  file: string,
  options: CliOptions,
): Promise<number> {
  const { decompileEnt } = await import("@tess/decompiler");
  const label = path.basename(file);
  const bytes = fs.readFileSync(file);

  out.begin("decompile", file);
  const reading = out.working("작품 읽는 중");
  let result;
  try {
    result = await decompileEnt(bytes, {
      sizes: options.sizes,
      keepSvg: options.keepSvg,
      strict: options.strict,
    });
  } catch (error) {
    reading.fail(`되돌리기 실패 — ${(error as Error).message}`);
    out.outro(out.red(`${label}: 실패`));
    return 1;
  }
  reading.done("작품 읽기");

  const outDir = options.out ?? `${file.replace(/\.ent$/i, "")}_tess`;
  const writing = out.working("소스와 에셋 쓰는 중");
  fs.mkdirSync(outDir, { recursive: true });
  const mainFile = path.join(outDir, "main.tess");
  fs.writeFileSync(mainFile, result.source);
  for (const asset of result.assets) {
    const target = path.join(outDir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }
  writing.done("파일 쓰기");

  const fragmentCount = result.assets.filter((asset) =>
    asset.path.endsWith(".tess"),
  ).length;

  const rows: Array<[string, string]> = [
    ["오브젝트 조각", `${fragmentCount}개`],
    ["모양 · 소리", `${result.assets.length - fragmentCount}개`],
  ];
  if (result.warnings.length > 0) {
    rows.push(["경고", out.yellow(`${result.warnings.length}개`)]);
  }
  if (result.notices.length > 0) {
    rows.push(["주의", out.grey(`${result.notices.length}개`)]);
  }
  out.note(out.details(rows), "요약");

  showDecompileNotes(result.warnings, result.notices, options);

  // Checks, for reference, that the decompiled source compiles again.
  try {
    const recheck = compileProject(result.source, {
      path: mainFile,
      assetDirs: [outDir],
      strict: options.strict,
    });
    if (recheck.ok)
      out.log.success("되돌린 소스가 다시 정상적으로 컴파일됩니다.");
    else {
      out.log.warn(
        `되돌린 소스에 아직 컴파일 에러가 ${recheck.errors.length}개 있습니다.\n` +
          out.dim(`node index.ts check ${mainFile}`),
      );
    }
  } catch {
    // The recompile is only a reference, so failure keeps the output.
  }

  out.outro(`${out.green("완료")}  ${label} ${out.dim("->")} ${mainFile}`);
  return 0;
}

async function main(argv: string[]): Promise<number | null> {
  const { options, rest } = parseArgs(argv);
  // One cache for the whole run: files shared by several inputs are parsed once,
  // and `run` keeps reusing it for every rebuild.
  options.cache = createCompileCache();
  const [first, ...others] = rest;
  const commands: Record<
    string,
    (
      file: string,
      options: CliOptions,
    ) => number | null | Promise<number | null>
  > = {
    check: runCheck,
    build: runBuild,
    run: runProject,
    ast: runAst,
    decompile: runDecompile,
  };

  const command = first && commands[first] ? first : "check";
  const files = first && commands[first] ? others : rest;

  if (files.length === 0) {
    console.error(USAGE);
    process.exit(2);
  }

  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (command !== "decompile" && ext === ".ent") {
      console.error(
        `${path.basename(file)}: .ent 파일을 바로 실행하거나 확인할 수 없습니다.` +
          ` 'decompile ${file}' 명령어로 Tess 소스로 변환하세요.`,
      );
      process.exit(2);
    }
    if (command === "decompile" && ext === ".tess") {
      console.error(
        `${path.basename(file)}: decompile 명령어는 .ent 파일을 인수로 받습니다.` +
          " Tess 소스를 엔트리 작품으로 만들려면 build 명령어를 사용하세요.",
      );
      process.exit(2);
    }
  }

  let failed = 0;
  let keepAlive = false;
  for (const file of files) {
    const code = await commands[command]!(file, options);
    if (code === null) keepAlive = true;
    else failed |= code;
  }
  if (!keepAlive) process.exit(failed ? 1 : 0);
  return null;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2));
}
