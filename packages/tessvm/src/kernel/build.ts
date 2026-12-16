/**
 * @fileoverview Builds kernel MoonBit source to wasm with `moon`, cached by source hash.
 * Returns null without `moon`, and the work runs on the JavaScript path.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

/** The package the generated module imports and the prelude beside it. */
const RUNTIME = new URL('./runtime.mbt', import.meta.url);

/** Prelude of integer kernels. */
const INT_RUNTIME = new URL('./int-runtime.mbt', import.meta.url);

/** Where the built modules are kept between runs. */
const CACHE = path.join(os.tmpdir(), 'tessvm-kernel');

/** Linear memory below this address is the shared region; the heap starts here. */
const HEAP_START = 1 << 22;

let toolchain: string | null | undefined;

/** The `moon` executable, or null when this machine has no toolchain. */
export function moonPath(): string | null {
  if (toolchain !== undefined) {
    return toolchain;
  }
  const candidates = [
    process.env.MOON_BIN,
    path.join(os.homedir(), '.moon', 'bin', 'moon'),
    'moon',
  ].filter((entry): entry is string => Boolean(entry));
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['version'], { stdio: 'ignore' });
      toolchain = candidate;
      return toolchain;
    } catch {
      // Try the next one.
    }
  }
  toolchain = null;
  return null;
}

export interface BuildResult {
  wasm: Uint8Array<ArrayBuffer>;
  /** Where it came from, for the line the cli prints. */
  cached: boolean;
  ms: number;
}

/**
 * Builds one kernel module. `size` is how many f64 slots the shared region
 * needs, which decides how much memory sits below the heap.
 */
export function buildKernel(source: string, exports: string[]): BuildResult | null {
  const moon = moonPath();
  if (!moon) {
    return null;
  }
  const prelude = fs.readFileSync(RUNTIME, 'utf8');
  const full = `${prelude}\n${source}`;
  const pkg = `import {\n  "moonbitlang/core/double",\n  "moonbitlang/core/math",\n}\n\n` +
    `options(\n  link: {\n    "wasm": {\n      "exports": [ ${
      exports.map((name) => JSON.stringify(name)).join(', ')
    } ],\n      "export-memory-name": "memory",\n      "heap-start-address": ${HEAP_START},\n    }\n  }\n)\n`;
  const key = createHash('sha256').update(full).update('\u0000').update(pkg).digest('hex').slice(0, 32);
  const cached = path.join(CACHE, `${key}.wasm`);
  const started = performance.now();
  if (fs.existsSync(cached)) {
    return { wasm: fs.readFileSync(cached), cached: true, ms: performance.now() - started };
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessvm-kernel-'));
  try {
    fs.writeFileSync(path.join(dir, 'moon.mod'), 'name = "tess/kernel"\nversion = "0.0.0"\npreferred_target = "wasm"\n');
    fs.writeFileSync(path.join(dir, 'moon.pkg'), pkg);
    fs.writeFileSync(path.join(dir, 'kernel.mbt'), full);
    execFileSync(moon, ['build', '--target', 'wasm', '--release', '--quiet'], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const built = path.join(dir, '_build', 'wasm', 'release', 'build', 'kernel.wasm');
    const wasm = fs.readFileSync(built);
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(cached, wasm);
    return { wasm, cached: false, ms: performance.now() - started };
  } catch (error) {
    const detail = error instanceof Error && 'stderr' in error
      ? String((error as { stderr?: Buffer }).stderr ?? '')
      : String(error);
    throw new Error(`커널을 빌드하지 못했습니다:\n${detail.slice(0, 4000)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** `moon-wasm-opt` beside `moon`, or null. */
function wasmOptPath(moon: string): string | null {
  const beside = path.join(path.dirname(moon), 'moon-wasm-opt');
  for (const candidate of [beside, path.join(os.homedir(), '.moon', 'bin', 'moon-wasm-opt')]) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Builds one integer kernel module (`int-plan.ts`), optimised with `moon-wasm-opt`
 * when it is there: the toolchain itself inlines nothing.
 */
export function buildIntKernel(source: string, exports: string[]): BuildResult | null {
  const moon = moonPath();
  if (!moon) {
    return null;
  }
  const full = `${fs.readFileSync(INT_RUNTIME, 'utf8')}\n${source}`;
  const pkg = `options(\n  link: {\n    "wasm": {\n      "exports": [ ${
    exports.map((name) => JSON.stringify(name)).join(', ')
  } ],\n      "export-memory-name": "memory",\n      "heap-start-address": ${HEAP_START},\n    }\n  }\n)\n`;
  const optimiser = wasmOptPath(moon);
  const key = createHash('sha256').update('int\u0000').update(full).update('\u0000').update(pkg)
    .update(optimiser ? 'opt' : 'plain').digest('hex').slice(0, 32);
  const cached = path.join(CACHE, `${key}.wasm`);
  const started = performance.now();
  if (fs.existsSync(cached)) {
    return { wasm: fs.readFileSync(cached), cached: true, ms: performance.now() - started };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessvm-kernel-'));
  try {
    fs.writeFileSync(path.join(dir, 'moon.mod'), 'name = "tess/kernel"\nversion = "0.0.0"\npreferred_target = "wasm"\n');
    fs.writeFileSync(path.join(dir, 'moon.pkg'), pkg);
    fs.writeFileSync(path.join(dir, 'kernel.mbt'), full);
    execFileSync(moon, ['build', '--target', 'wasm', '--release', '--warn-list', '-a', '--quiet'], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const built = path.join(dir, '_build', 'wasm', 'release', 'build', 'kernel.wasm');
    let output = built;
    if (optimiser) {
      output = path.join(dir, 'kernel-opt.wasm');
      execFileSync(optimiser, [built, '--all-features', '-O3', '--flexible-inline-max-function-size', '80', '--low-memory-unused', '--converge', '-o', output], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    const wasm = fs.readFileSync(output);
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(cached, wasm);
    return { wasm, cached: false, ms: performance.now() - started };
  } catch (error) {
    const detail = error instanceof Error && 'stderr' in error
      ? String((error as { stderr?: Buffer }).stderr ?? '')
      : String(error);
    throw new Error(`정수 커널을 빌드하지 못했습니다:\n${detail.slice(0, 4000)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
