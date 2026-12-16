/**
 * @fileoverview Attaches an integer kernel: mirrors the lists and globals a root reaches into linear
 * memory, runs the root, and copies back what it wrote. A call the kernel cannot finish the way
 * javascript would traps, leaves the work untouched, and runs in javascript instead.
 */
import {
  INT_DESCRIPTOR,
  INT_GLOBALS,
  INT_LIMIT,
  INT_LISTS,
  INT_WIDEN,
  canonicalInt,
  type IntKernelPlan,
  type IntRoot,
} from './int-plan.ts';
import type { Variable } from '../runtime/model.ts';

/** List cells are placed from here up, clear of the module's own heap. */
const LIST_FLOOR = 1 << 26;

/** Calls timed, after the first, before deciding whether a root is worth its crossing. */
const TRIAL_CALLS = 16;

/** Crossing this many times the time inside drops a root on the spot. */
const FAR_COSTLIER = 8;

/** Failed checks or traps after which a root stays in javascript. */
const STRIKES = 3;

export interface IntKernelHandle {
  roots: Map<number, IntRoot>;
  depth: number;
  /** The root's value, or null when javascript should run the call. */
  run(root: number, args: unknown[] | undefined): number | null;
  /** Whether the root may still run here; false means javascript has it for good. */
  live(root: number): boolean;
  /**
   * Milliseconds the next call would spend copying lists that were copied in for nothing before,
   * or 0. Such a call should run in javascript once and be passed to `weigh`.
   */
  copyCost(root: number): number;
  /** Keeps the root in javascript when its call there took less than the copy would. */
  weigh(root: number, javascriptMs: number, copyMs: number): void;
  /** Calls run, given back, trapped, roots dropped, milliseconds inside the module and spent copying. */
  readonly stats: { runs: number; fallbacks: number; traps: number; dropped: number; ms: number; copyMs: number };
}

interface Mirror {
  base: number;
  capacity: number;
  wide: boolean;
  /** Set once a value past 32 bits was written. */
  forceWide: boolean;
  /** Revision the mirror matches, or NaN. */
  synced: number;
  length: number;
  /** Revision whose items failed the integer check. */
  bad: number;
  /** Largest magnitude among the items. */
  mag: number;
  /** Milliseconds the last full copy took. */
  copyMs: number;
  /** Set once copying this list in cost far more than the call it served. */
  wasted: boolean;
}

/** An argument as a whole number, or NaN. */
function wholeArg(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && Math.abs(raw) <= INT_LIMIT ? raw : NaN;
  }
  return canonicalInt(raw) ?? NaN;
}

export function attachIntKernel(
  wasm: Uint8Array<ArrayBuffer> | WebAssembly.Module,
  plan: Pick<IntKernelPlan, 'roots' | 'lists' | 'globals' | 'depth'>,
  variables: Variable[],
): IntKernelHandle | null {
  let exports: Record<string, unknown>;
  try {
    const module = wasm instanceof WebAssembly.Module ? wasm : new WebAssembly.Module(wasm);
    const imports: Record<string, Record<string, () => number>> = {};
    for (const entry of WebAssembly.Module.imports(module)) {
      if (entry.kind === 'function') {
        (imports[entry.module] ??= {})[entry.name] = () => 0;
      }
    }
    exports = new WebAssembly.Instance(module, imports).exports as Record<string, unknown>;
  } catch {
    return null;
  }
  const memory = exports.memory as WebAssembly.Memory | undefined;
  if (!memory) {
    return null;
  }
  const entries = new Map<number, (...args: number[]) => number>();
  for (const [index, root] of plan.roots) {
    const fn = exports[root.name];
    if (typeof fn !== 'function') {
      return null;
    }
    entries.set(index, fn as (...args: number[]) => number);
  }
  const lists = plan.lists.map((index) => variables[index]!);
  const globals = plan.globals.map((index) => variables[index]!);
  if (lists.some((variable) => !variable?.isList) || globals.some((variable) => !variable || variable.isList)) {
    return null;
  }
  const mirrors: Mirror[] = lists.map(() => ({
    base: 0, capacity: 0, wide: false, forceWide: false, synced: NaN, length: -1, bad: NaN, mag: 0,
    copyMs: 0, wasted: false,
  }));
  let top = Math.max(memory.buffer.byteLength, LIST_FLOOR);
  const stats = { runs: 0, fallbacks: 0, traps: 0, dropped: 0, ms: 0, copyMs: 0 };
  const strikes = new Map<number, number>();
  const dropped = new Set<number>();
  const weighed = new Set<number>();
  const trial = new Map<number, { calls: number; cross: number; inside: number }>(
    [...plan.roots.keys()].map((index) => [index, { calls: 0, cross: 0, inside: 0 }]),
  );

  function strike(root: number): null {
    const count = (strikes.get(root) ?? 0) + 1;
    strikes.set(root, count);
    if (count >= STRIKES) {
      dropped.add(root);
      stats.dropped += 1;
    }
    stats.fallbacks += 1;
    return null;
  }

  function place(mirror: Mirror, length: number, wide: boolean): void {
    if (mirror.capacity >= length && mirror.wide === wide) {
      return;
    }
    const bytes = Math.max(length, 1) * (wide ? 8 : 4);
    if (top + bytes > memory!.buffer.byteLength) {
      memory!.grow(Math.ceil((top + bytes - memory!.buffer.byteLength) / 65536));
    }
    mirror.base = top;
    mirror.capacity = length;
    mirror.wide = wide;
    top = (top + bytes + 7) & ~7;
  }

  /** Copies one list in when javascript wrote it since the last sync. */
  function upload(k: number): boolean {
    const variable = lists[k]!;
    const mirror = mirrors[k]!;
    const values = variable.values;
    const records = values ? null : variable.array;
    const length = values ? values.length : records!.length;
    if (mirror.synced === variable.revision && mirror.length === length) {
      return true;
    }
    if (mirror.bad === variable.revision) {
      return false;
    }
    const started = performance.now();
    let wide = mirror.forceWide;
    let mag = 0;
    if (!wide) {
      place(mirror, length, false);
      const cells = new Int32Array(memory!.buffer, mirror.base, length);
      for (let at = 0; at < length; at += 1) {
        const raw = values ? values[at] : records![at]!.data;
        const n = typeof raw === 'number' ? raw : canonicalInt(raw) ?? NaN;
        cells[at] = n;
        const size = n < 0 ? -n : n;
        if (size > mag) {
          mag = size;
        }
        if (cells[at] !== n) {
          if (Number.isInteger(n) && Math.abs(n) <= INT_LIMIT) {
            wide = true;
            break;
          }
          mirror.bad = variable.revision;
          return false;
        }
      }
    }
    if (wide) {
      place(mirror, length, true);
      const cells = new BigInt64Array(memory!.buffer, mirror.base, length);
      for (let at = 0; at < length; at += 1) {
        const raw = values ? values[at] : records![at]!.data;
        const n = typeof raw === 'number' ? raw : canonicalInt(raw) ?? NaN;
        if (!Number.isInteger(n) || Math.abs(n) > INT_LIMIT) {
          mirror.bad = variable.revision;
          return false;
        }
        mag = Math.max(mag, Math.abs(n));
        cells[at] = BigInt(n);
      }
    }
    mirror.mag = mag;
    mirror.synced = variable.revision;
    mirror.length = length;
    mirror.copyMs = performance.now() - started;
    return true;
  }

  /**
   * Copies the written range back. A cell that held text keeps it when the
   * number is the same, so only cells the kernel changed turn into numbers.
   */
  function download(k: number, low: number, high: number): void {
    const variable = lists[k]!;
    const mirror = mirrors[k]!;
    const cells = mirror.wide
      ? new BigInt64Array(memory!.buffer, mirror.base, mirror.length)
      : new Int32Array(memory!.buffer, mirror.base, mirror.length);
    const values = variable.values;
    if (values) {
      for (let at = low - 1; at < high; at += 1) {
        const next = Number(cells[at]);
        const old = values[at];
        if (old !== next && !(typeof old === 'string' && Number(old) === next)) {
          values[at] = next;
        }
      }
    } else {
      const records = variable.array;
      for (let at = low - 1; at < high; at += 1) {
        const next = Number(cells[at]);
        const old = records[at]!.data;
        if (old !== next && !(typeof old === 'string' && Number(old) === next)) {
          records[at]!.data = next;
        }
      }
    }
    variable.touch();
    mirror.synced = variable.revision;
  }

  return {
    roots: plan.roots,
    depth: plan.depth,
    stats,
    live(index) {
      return !dropped.has(index);
    },
    copyCost(index) {
      const root = plan.roots.get(index);
      if (!root || dropped.has(index) || weighed.has(index)) {
        return 0;
      }
      let cost = 0;
      for (const k of root.lists) {
        const mirror = mirrors[k]!;
        const variable = lists[k]!;
        if (mirror.wasted && mirror.synced !== variable.revision) {
          cost += mirror.copyMs;
        }
      }
      return cost;
    },
    weigh(index, javascriptMs, copyMs) {
      weighed.add(index);
      if (javascriptMs < copyMs && !dropped.has(index)) {
        dropped.add(index);
        stats.dropped += 1;
      }
    },
    run(index, rawArgs) {
      const fn = entries.get(index);
      const root = plan.roots.get(index);
      if (!fn || !root || dropped.has(index)) {
        return null;
      }
      const started = performance.now();
      const args: number[] = [];
      for (let at = 0; at < root.arity; at += 1) {
        const n = wholeArg(rawArgs?.[at]);
        if (Number.isNaN(n)) {
          stats.fallbacks += 1;
          return null;
        }
        args.push(n);
      }
      try {
        for (const k of root.lists) {
          if (!upload(k)) {
            return strike(index);
          }
        }
      } catch {
        // Memory could not grow.
        dropped.add(index);
        stats.dropped += 1;
        return null;
      }
      const descriptors = new Int32Array(memory!.buffer, INT_LISTS, Math.max(1, lists.length) * (INT_DESCRIPTOR / 4));
      const magnitudes = new BigInt64Array(memory!.buffer, INT_LISTS, Math.max(1, lists.length) * (INT_DESCRIPTOR / 8));
      let anyWide = false;
      for (const k of root.lists) {
        const at = k * (INT_DESCRIPTOR / 4);
        const mirror = mirrors[k]!;
        descriptors[at] = mirror.base;
        descriptors[at + 1] = mirror.length;
        descriptors[at + 2] = 0x7fffffff;
        descriptors[at + 3] = 0;
        descriptors[at + 4] = mirror.wide ? 1 : 0;
        magnitudes[k * (INT_DESCRIPTOR / 8) + 3] = BigInt(mirror.mag);
        anyWide ||= mirror.wide;
      }
      new Int32Array(memory!.buffer, INT_WIDEN, 1)[0] = 0;
      const slots = new Float64Array(memory!.buffer, INT_GLOBALS, Math.max(1, globals.length));
      const before: number[] = [];
      for (const g of root.globals) {
        const n = wholeArg(globals[g]!.value);
        if (Number.isNaN(n)) {
          return strike(index);
        }
        slots[g] = n;
        before.push(n);
      }
      const entered = performance.now();
      let result: number;
      try {
        result = fn(...args, anyWide ? 1 : 0);
      } catch (error) {
        if (!(error instanceof WebAssembly.RuntimeError) && !(error instanceof RangeError)) {
          throw error;
        }
        // Javascript still holds every value from before the call; the mirrors the call wrote are stale.
        const after = new Int32Array(memory!.buffer, INT_LISTS, Math.max(1, lists.length) * (INT_DESCRIPTOR / 4));
        for (const k of root.lists) {
          const at = k * (INT_DESCRIPTOR / 4);
          if (after[at + 3]! >= after[at + 2]!) {
            mirrors[k]!.synced = NaN;
          }
        }
        const widen = new Int32Array(memory!.buffer, INT_WIDEN, 1)[0]!;
        if (widen > 0) {
          mirrors[widen - 1]!.forceWide = true;
          mirrors[widen - 1]!.synced = NaN;
          stats.fallbacks += 1;
          return null;
        }
        stats.traps += 1;
        return strike(index);
      }
      const left = performance.now();
      stats.ms += left - entered;
      const written = new Float64Array(memory!.buffer, INT_GLOBALS, Math.max(1, globals.length));
      root.globals.forEach((g, at) => {
        if (written[g] !== before[at]) {
          globals[g]!.setValue(written[g]!);
        }
      });
      const marks = new Int32Array(memory!.buffer, INT_LISTS, Math.max(1, lists.length) * (INT_DESCRIPTOR / 4));
      const grown = new BigInt64Array(memory!.buffer, INT_LISTS, Math.max(1, lists.length) * (INT_DESCRIPTOR / 8));
      for (const k of root.lists) {
        const at = k * (INT_DESCRIPTOR / 4);
        const low = marks[at + 2]!;
        const high = marks[at + 3]!;
        if (high >= low) {
          mirrors[k]!.mag = Number(grown[k * (INT_DESCRIPTOR / 8) + 3]);
          download(k, low, high);
        }
      }
      stats.runs += 1;
      const watch = trial.get(index);
      if (watch) {
        const inside = left - entered;
        const cross = entered - started + (performance.now() - left);
        stats.copyMs += cross;
        // Copies that dwarf the work done stop the root at once, the first call included.
        if (cross > FAR_COSTLIER * inside + 1) {
          for (const k of root.lists) {
            if (mirrors[k]!.copyMs > inside) {
              mirrors[k]!.wasted = true;
            }
          }
          trial.delete(index);
          dropped.add(index);
          stats.dropped += 1;
          return result;
        }
        // Otherwise the first call is left out: it carries one-time copies of tables the kernel then keeps.
        if (watch.calls > 0) {
          watch.inside += inside;
          watch.cross += cross;
        }
        watch.calls += 1;
        if (watch.calls > TRIAL_CALLS) {
          trial.delete(index);
          if (watch.cross > watch.inside) {
            dropped.add(index);
            stats.dropped += 1;
          }
        }
      }
      return result;
    },
  };
}
