/**
 * @fileoverview Prebuilds a work's kernel on the Node side; the page uses the wasm only when
 * its own plan fingerprint matches the server's.
 */
import { Vm } from '../runtime/engine.ts';
import { SilentAudioEngine } from '../audio/silent.ts';
import { buildIntKernel, buildKernel, moonPath } from './build.ts';
import type { IntKernelPlan } from './int-plan.ts';
import { fingerprint, type KernelPlan } from './plan.ts';

export interface PreparedKernel {
  wasm: Uint8Array<ArrayBuffer>;
  fingerprint: string;
  /** Functions the kernel took over, and how deep their calls run. */
  roots: number;
  slots: number;
  /** Functions it could not take, with the block that stopped each one. */
  rejected: Map<string, string>;
  ms: number;
  cached: boolean;
}

export interface PrepareResult {
  kernel: PreparedKernel | null;
  /** Why there is none, when there is none. */
  reason: string;
}

/**
 * Plans and builds the kernel for a project. Never throws: a work that cannot
 * have one runs exactly as it did before.
 */
export function prepareKernel(project: unknown): PrepareResult {
  if (!moonPath()) {
    return { kernel: null, reason: 'moonbit 툴체인이 없습니다 (moon)' };
  }
  let plan: KernelPlan | null = null;
  try {
    const vm = new Vm({
      renderer: null,
      audio: new SilentAudioEngine(),
      kernel: (found) => {
        plan = found;
        return null;
      },
    });
    vm.load(project as never);
    if (vm.fastPaths) {
      return { kernel: null, reason: '빠른 경로 작품은 자바스크립트 커널을 씁니다' };
    }
  } catch (error) {
    return { kernel: null, reason: `계획을 세우지 못했습니다: ${String(error)}` };
  }
  const made = plan as KernelPlan | null;
  if (!made || !made.roots.size) {
    return { kernel: null, reason: 'wasm 으로 내릴 수 있는 함수가 없습니다' };
  }
  try {
    const built = buildKernel(made.source, [...made.roots.values()].map((root) => root.name));
    if (!built) {
      return { kernel: null, reason: 'moonbit 툴체인이 없습니다 (moon)' };
    }
    return {
      kernel: {
        wasm: built.wasm,
        fingerprint: fingerprint(made.source),
        roots: made.roots.size,
        slots: made.size,
        rejected: made.rejected,
        ms: built.ms,
        cached: built.cached,
      },
      reason: '',
    };
  } catch (error) {
    return { kernel: null, reason: String(error instanceof Error ? error.message : error) };
  }
}

/**
 * Plans and builds the integer kernel for a project (`int-plan.ts`). Never
 * throws; `rejected` is left out of the result since `tessvm check` reads the plan.
 */
export function prepareIntKernel(project: unknown): PrepareResult {
  if (!moonPath()) {
    return { kernel: null, reason: 'moonbit 툴체인이 없습니다 (moon)' };
  }
  let plan: IntKernelPlan | null = null;
  try {
    const vm = new Vm({
      renderer: null,
      audio: new SilentAudioEngine(),
      intKernel: (found) => {
        plan = found;
        return null;
      },
    });
    vm.load(project as never);
  } catch (error) {
    return { kernel: null, reason: `계획을 세우지 못했습니다: ${String(error)}` };
  }
  const made = plan as IntKernelPlan | null;
  if (!made || !made.roots.size) {
    return { kernel: null, reason: '정수 커널로 내릴 반복 함수가 없습니다' };
  }
  try {
    const built = buildIntKernel(made.source, [...made.roots.values()].map((root) => root.name));
    if (!built) {
      return { kernel: null, reason: 'moonbit 툴체인이 없습니다 (moon)' };
    }
    return {
      kernel: {
        wasm: built.wasm,
        fingerprint: fingerprint(made.source),
        roots: made.roots.size,
        slots: made.lists.length + made.globals.length,
        rejected: made.rejected,
        ms: built.ms,
        cached: built.cached,
      },
      reason: '',
    };
  } catch (error) {
    return { kernel: null, reason: String(error instanceof Error ? error.message : error) };
  }
}
