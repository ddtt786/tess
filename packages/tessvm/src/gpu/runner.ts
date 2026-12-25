/**
 * @fileoverview Runs planned loops on the card. A loop starts on the processor,
 * is compared with it once when its shader is ready, and from then on stays on
 * the card unless the two disagree.
 */
import { isNumber } from '../runtime/cast.ts';
import type { Variable } from '../runtime/model.ts';
import type { GpuDevice, GpuList, GpuProgram, Keep } from './device.ts';
import type { DirectDevice, DirectProgram } from './webgpu.ts';
import { MAX_SCRATCH, directLists, uniformCount, type Count, type GpuLoop, type GpuPlan, type Line, type Sum, type Term } from './plan.ts';

/** Loops shorter than this stay on the processor. */
const MIN_ROUNDS = 64;
/** Share of cells that may differ between the card and the processor. */
const MAX_WRONG = 0.2;
/** How far apart two cells may be, against the larger one. */
const NEAR = 0.01;
/** Calls in a row the card may leave unanswered. */
const MAX_MISSES = 8;
/** Rounds past this are not whole numbers in 32 bits. */
const MAX_SIDE = 2 ** 24;

type Stage = 'idle' | 'pending' | 'checking' | 'on' | 'off';

interface LoopState {
  stage: Stage;
  program: GpuProgram | DirectProgram | null;
  why: string;
  runs: number;
  /** Calls the card has left unanswered since its last answer. */
  misses: number;
  /** Answer held until the processor has done the same loop. */
  held: Answer | null;
  /** Answer to put away once the last round has run. */
  done: Answer | 'direct' | null;
  /** What a WebGPU loop has to be compared with: its lists before and after. */
  trial: Array<{ variable: Variable; before: Float32Array; after: Float32Array }> | null;
}

interface Answer {
  /** Null for a site whose list stays on the card. */
  answers: Array<Float32Array | null>;
  size: Size;
  values: number[];
}

/** A list whose newest items are on the card. */
interface CardList {
  /** Revision of the card's copy. */
  tag: number;
  /** Revision of the list here when the card wrote it. */
  known: number;
  length: number;
}

interface Size {
  width: number;
  inner: number;
  outer: number;
  total: number;
  seed: number;
}

export interface GpuReport {
  fn: number;
  stage: Stage;
  why: string;
  runs: number;
  card: 'WebGL2' | 'WebGPU';
}

/** Rounds of a loop, or NaN when they cannot be told. */
export function rounds(count: Count, values: number[]): number {
  if (count.kind === 'times') {
    return Math.max(0, Math.floor(values[count.times]!));
  }
  const start = sum(count.start, values);
  const step = sum(count.step, values);
  const limit = values[count.limit]!;
  const up = count.op === '<' || count.op === '<=';
  if (!Number.isInteger(start) || !Number.isInteger(step) || (up ? step <= 0 : step >= 0)) {
    return NaN;
  }
  const span = (limit - start) / step;
  return Math.max(0, count.op.endsWith('=') ? Math.floor(span) + 1 : Math.ceil(span));
}

function sum(terms: Term[], values: number[]): number {
  return terms.reduce((total, term) => total + values[term.input]! * term.sign, 0);
}

export class GpuRunner {
  private readonly plan: GpuPlan;
  private readonly variables: Variable[];
  private readonly states: LoopState[];
  private readonly open: () => GpuDevice | null;
  private device: GpuDevice | null | undefined;
  /** Set when the work runs on WebGPU, which then takes every loop. */
  private direct: DirectDevice | null = null;
  private opening = false;
  private disposed = false;
  private readonly stateVariable: Variable | undefined;
  private readonly leftVariable: Variable | undefined;
  private readonly listsVariable: Variable | undefined;
  private readonly card = new Map<Variable, CardList>();
  private tag = 0;
  private seed = 0;
  private readonly told = new Set<string>();

  constructor(plan: GpuPlan, variables: Variable[], open: () => GpuDevice | null,
    openDirect: (() => Promise<DirectDevice | null>) | null = null) {
    this.plan = plan;
    this.variables = variables;
    this.open = open;
    this.states = plan.loops.map(() => ({ stage: 'idle', program: null, why: '', runs: 0, misses: 0, held: null, done: null, trial: null }));
    if (openDirect && plan.prefersDirect) {
      this.opening = true;
      void this.settleDirect(openDirect);
    }
    const named = (name: string) =>
      variables.find((variable) => !variable.isList && variable.objectId === null && variable.name === name);
    this.stateVariable = named('$GPU_STATE');
    this.leftVariable = named('$GPU_LEFT');
    this.listsVariable = named('$GPU_LISTS');
    this.listsVariable?.setValue(1);
    const send = named('$GPU_SEND');
    if (send) send.onWrite = () => this.resend();
  }

  private async settleDirect(open: () => Promise<DirectDevice | null>): Promise<void> {
    const device = await open().catch(() => null);
    this.opening = false;
    if (this.disposed) {
      device?.dispose();
    } else {
      this.direct = device;
    }
  }

  /** The loop in the form the card in use runs. */
  private loopAt(at: number): GpuLoop {
    const loop = this.plan.loops[at]!;
    return this.direct ? loop.direct! : loop;
  }

  /**
   * Runs one loop. Answers with what its growing variables hold before the last
   * round, which the caller then runs itself before `settle`; null leaves the
   * whole loop to it. The last item is 1 when the caller should skip the round.
   */
  run(at: number, raw: unknown[]): number[] | null {
    let starts: number[] | null = null;
    try {
      starts = this.start(at, raw);
    } catch (error) {
      this.drop(this.states[at]!, error instanceof Error ? error.message : String(error));
    }
    if (!starts && this.card.size) {
      const loop = this.loopAt(at);
      for (const index of [...loop.reads, ...loop.writes, ...loop.scratch]) {
        this.fetch(this.variables[index]!);
      }
    }
    return starts;
  }

  private start(at: number, raw: unknown[]): number[] | null {
    const loop = this.loopAt(at);
    const state = this.states[at]!;
    state.held = null;
    state.trial = null;
    if (this.opening) {
      state.stage = 'pending';
      return null;
    }
    if (state.stage === 'off' || (!state.program && !this.prepare(loop, state))) {
      return null;
    }
    if (state.stage === 'pending') {
      const made = state.program!.state();
      if (made === 'failed') {
        this.drop(state, '셰이더를 만들지 못했습니다');
      } else if (made === 'ready') {
        state.stage = loop.random ? 'on' : 'checking';
      }
      if (made !== 'ready') {
        return null;
      }
    }
    const values: number[] = [];
    for (const value of raw.slice(0, loop.inputs.length)) {
      const n = typeof value === 'number' ? value : isNumber(value) ? Number(value) : NaN;
      if (!Number.isFinite(n)) {
        return null;
      }
      values.push(n);
    }
    const size = this.sizeOf(loop, values);
    if (!size) {
      return null;
    }
    const wide = loop.scratch.find((index) => this.variables[index]!.size > MAX_SCRATCH);
    if (wide !== undefined) {
      this.drop(state, `리스트 '${this.variables[wide]!.name}'을 읽으면서 씁니다`);
      return null;
    }
    if (this.direct) {
      return this.startDirect(loop, state, state.program as DirectProgram, size, values);
    }
    const program = state.program as GpuProgram;
    const lists = loop.reads.map((index) => this.listOf(this.variables[index]!));
    const keeps = loop.sites.map((_, site) => (state.stage === 'on' ? this.keep(loop, site, size, values) : null));
    // A list written here has to have all its items here.
    loop.sites.forEach((site, k) => {
      if (state.stage === 'on' && !keeps[k]) this.fetch(this.variables[loop.writes[site.list]!]!);
    });
    const blind = loop.reads.some((index) => this.card.has(this.variables[index]!));
    const answers = program.run(this.uniforms(loop, values, lists), size, lists, keeps);
    if (!answers) {
      this.miss(state, program, lists);
      return null;
    }
    state.misses = 0;
    if (state.stage === 'checking') {
      state.held = { answers, size, values };
      return null;
    }
    state.runs += 1;
    state.done = { answers, size, values };
    keeps.forEach((keep, site) => {
      if (keep && !answers[site]) {
        const variable = this.variables[loop.writes[loop.sites[site]!.list]!]!;
        this.card.set(variable, { tag: keep.tag, known: variable.revision, length: variable.size });
        variable.sync = () => this.fetch(variable);
      }
    });
    return this.starts(loop, size, values, blind);
  }

  /** What the growing variables hold before the last round, and whether to skip it. */
  private starts(loop: GpuLoop, size: Size, values: number[], blind: boolean): number[] {
    return [...loop.growths.flatMap((growth) => [
      growth.entry < 0 ? 0 : values[growth.entry]! + (size.outer - 1) * outerGrowth(growth, values, size.inner),
      (blind ? size.inner : size.inner - 1) * sum(growth.inner, values),
    ]), blind ? 1 : 0];
  }

  private startDirect(loop: GpuLoop, state: LoopState, program: DirectProgram, size: Size, values: number[]): number[] | null {
    const indexes = directLists(loop);
    const ints = this.ints(loop, size, values, indexes);
    if (!ints) {
      return null;
    }
    const checking = state.stage === 'checking';
    const variables = indexes.map((index) => this.variables[index]!);
    const written = variables.filter((_, at) => loop.writes.includes(indexes[at]!));
    if (checking) {
      written.forEach((variable) => this.fetch(variable));
    }
    const lists = variables.map((variable) => this.listOf(variable));
    const blind = loop.reads.some((index) => this.card.has(this.variables[index]!));
    const tags = variables.map((variable) => (written.includes(variable) ? (this.tag -= 1) : 0));
    const reads = loop.reads.map((index) => lists[indexes.indexOf(index)]!);
    if (!program.run(this.uniforms(loop, values, reads), ints, lists, tags)) {
      this.miss(state, program, lists);
      return null;
    }
    state.misses = 0;
    if (checking) {
      // The processor runs the loop next, so the card's lists are only looked at.
      state.trial = written.map((variable) => {
        const before = new Float32Array(variable.size);
        listOf(variable, 0).fill(before);
        return { variable, before, after: this.direct!.fetch(variable, NaN)?.slice(0, variable.size) ?? new Float32Array(0) };
      });
      return null;
    }
    state.runs += 1;
    state.done = 'direct';
    written.forEach((variable) => {
      this.card.set(variable, { tag: tags[variables.indexOf(variable)]!, known: variable.revision, length: variable.size });
      variable.sync = () => this.fetch(variable);
    });
    return this.starts(loop, size, values, blind);
  }

  /** Whole numbers of a WebGPU loop: sizes, then first cell and steps of each site, then list lengths. */
  private ints(loop: GpuLoop, size: Size, values: number[], lists: number[]): Int32Array<ArrayBuffer> | null {
    const ints = [size.width, size.inner, size.total, size.seed];
    for (const { linear } of loop.sites) {
      const { first, outer, inner } = place(linear!, values, size.inner);
      ints.push(first, outer, inner, 0);
    }
    const lengths = lists.map((index) => this.variables[index]!.size);
    while (lengths.length % 4) lengths.push(0);
    ints.push(...lengths);
    return ints.every((value) => (value | 0) === value) ? Int32Array.from(ints) : null;
  }

  /** Puts the answers in the lists that are kept here. */
  settle(at: number): void {
    const loop = this.loopAt(at);
    const state = this.states[at]!;
    const done = state.done;
    if (!done) {
      return;
    }
    state.done = null;
    if (done === 'direct') {
      loop.writes.filter((index) => !this.plan.resident.has(index)).forEach((index) => this.fetch(this.variables[index]!));
    } else if (done.answers.some((answer) => answer)) {
      this.store(loop, done, (list, cell, value) => {
        list[cell] = value;
      });
    }
    for (const index of loop.writes) {
      const variable = this.variables[index]!;
      const held = this.card.get(variable);
      if (held) {
        held.known = variable.revision;
      } else if (done !== 'direct') {
        variable.touch();
      }
    }
  }

  /** Brings the lists of `GpuPlan.syncs` back. */
  sync(at: number): void {
    if (this.card.size) {
      for (const index of this.plan.syncs[at]!) {
        this.fetch(this.variables[index]!);
      }
    }
  }

  /** The items of a list on the card as a picture, or null when they are here. */
  picture(variable: Variable, width: number, height: number): OffscreenCanvas | HTMLCanvasElement | ImageBitmap | null {
    const held = this.card.get(variable);
    return held && held.length === variable.size ? (this.direct ?? this.device!).picture(variable, width, height) : null;
  }

  /** Forgets what the card holds; the lists here are being put back to their start. */
  reset(): void {
    this.card.forEach((_, variable) => this.release(variable));
    this.states.forEach((state) => {
      state.held = null;
      state.trial = null;
      state.done = null;
    });
  }

  private release(variable: Variable): void {
    this.card.delete(variable);
    variable.sync = null;
  }

  /** `$GPU_SEND`: lists written here since the card wrote them go to the card again. */
  private resend(): void {
    this.card.forEach((held, variable) => {
      if (held.known !== variable.revision) this.release(variable);
    });
  }

  private fetch(variable: Variable): void {
    const held = this.card.get(variable);
    if (!held) {
      return;
    }
    this.release(variable);
    const items = variable.values!;
    if (items.length !== held.length) {
      return;
    }
    variable.touch();
    const cells = (this.direct ?? this.device!).fetch(variable, variable.revision);
    if (cells) {
      for (let at = 0; at < items.length; at += 1) items[at] = cells[at]!;
    }
  }

  /** Where a site's answers stay on the card: one site, writing cell after cell inside the list. */
  private keep(loop: GpuLoop, at: number, size: Size, values: number[]): Keep | null {
    const site = loop.sites[at]!;
    const index = loop.writes[site.list]!;
    if (!site.linear || !this.plan.resident.has(index) || loop.sites.some((other, k) => k !== at && other.list === site.list)) {
      return null;
    }
    const line = place(site.linear, values, size.inner);
    if ((size.inner > 1 && line.inner !== 1) || (size.outer > 1 && line.outer !== size.inner)) {
      return null;
    }
    const variable = this.variables[index]!;
    const first = line.first - 1;
    if (!Number.isInteger(first) || first < 0 || first + size.total > variable.size) {
      return null;
    }
    this.tag -= 1;
    return { list: this.listOf(variable), first, tag: this.tag };
  }

  private listOf(variable: Variable): GpuList {
    const held = this.card.get(variable);
    if (held && held.length !== variable.size) {
      this.release(variable);
    }
    return listOf(variable, this.card.get(variable)?.tag ?? variable.revision);
  }

  /** The processor has finished the loop: its lists settle whether the card may take over. */
  check(at: number): void {
    const state = this.states[at]!;
    const { held, trial } = state;
    if (!held && !trial) {
      return;
    }
    state.held = null;
    state.trial = null;
    let cells = 0;
    let wrong = 0;
    const compare = (mine: number, value: number) => {
      cells += 1;
      if (!(Math.abs(mine - value) <= Math.max(1e-3, NEAR * Math.max(Math.abs(mine), Math.abs(value))))) {
        wrong += 1;
      }
    };
    if (held) {
      this.store(this.plan.loops[at]!, held, (list, cell, value) => compare(Number(list[cell]), value));
    }
    for (const { variable, before, after } of trial ?? []) {
      variable.values!.forEach((item, cell) => {
        // Cells neither side has changed say nothing.
        if (Math.fround(Number(item)) !== before[cell] || after[cell] !== before[cell]) {
          compare(Number(item), after[cell]!);
        }
      });
    }
    if (wrong > cells * MAX_WRONG) {
      this.drop(state, `계산 결과가 다릅니다 (${cells}칸 중 ${wrong}칸)`);
    } else {
      state.stage = 'on';
    }
  }

  /** Puts `$GPU_STATE` and `$GPU_LEFT` up to date. */
  publish(): void {
    if (this.device === null && !this.direct && !this.opening && this.listsVariable && this.listsVariable.value !== 0) this.listsVariable.setValue(0);
    if (!this.stateVariable && !this.leftVariable) {
      return;
    }
    for (const state of this.states) {
      if (state.stage === 'pending' && state.program?.state() === 'failed') {
        this.drop(state, '셰이더를 만들지 못했습니다');
      }
    }
    const left = this.states.filter((state) => state.stage === 'pending' || state.stage === 'checking').length;
    const mode = this.states.some((state) => state.stage === 'on') ? 2 : left ? 1 : 0;
    if (this.stateVariable && this.stateVariable.value !== mode) this.stateVariable.setValue(mode);
    if (this.leftVariable && this.leftVariable.value !== left) this.leftVariable.setValue(left);
  }

  report(): GpuReport[] {
    const card = this.direct ? 'WebGPU' : 'WebGL2';
    return [
      ...this.states.map(({ stage, why, runs }, at) => ({ fn: this.plan.loops[at]!.fn, stage, why, runs, card } as const)),
      ...this.plan.rejected.map(({ fn, why }) => ({ fn, stage: 'off', why, runs: 0, card } as const)),
    ];
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
    this.states.forEach((state) => {
      state.program?.dispose();
      state.program = null;
      state.stage = 'off';
    });
    this.device?.dispose();
    this.device = null;
    this.direct?.dispose();
  }

  private prepare(loop: GpuLoop, state: LoopState): boolean {
    if (!this.direct && this.device === undefined) {
      this.device = this.open();
    }
    const device = this.direct ?? this.device;
    const why = !device ? 'WebGL2를 쓸 수 없습니다'
      : (this.direct ? '' : loop.why) || device.refuses(loop, uniformCount(loop));
    if (why) {
      this.drop(state, why);
      return false;
    }
    state.program = device!.program(loop);
    state.stage = 'pending';
    return true;
  }

  /** Leaves one call to the processor, and the loop too once the card keeps failing. */
  private miss(state: LoopState, program: GpuProgram | DirectProgram, lists: GpuList[]): void {
    const failed = program.state() === 'failed';
    // Text in a list is for this call only; anything else is the card's.
    if (!failed && !lists.every((list) => list.fill(new Float32Array(list.length)))) {
      return;
    }
    state.misses += 1;
    if (failed || state.misses >= MAX_MISSES) {
      this.drop(state, '그래픽 카드가 답하지 않습니다');
    }
  }

  private drop(state: LoopState, why: string): void {
    state.stage = 'off';
    state.why = why;
    state.held = null;
    state.program?.dispose();
    state.program = null;
    if (!this.told.has(why)) {
      this.told.add(why);
      console.info(`[tessvm] $GPU 함수를 CPU로 계산합니다: ${why}`);
    }
  }

  private sizeOf(loop: GpuLoop, values: number[]): Size | null {
    const inner = rounds(loop.inner, values);
    const outer = loop.outer ? rounds(loop.outer, values) : 1;
    const total = inner * outer;
    const { capacity, maxWidth: limit } = (this.direct ?? this.device)!;
    if (!(total >= MIN_ROUNDS) || total > capacity || inner > MAX_SIDE || outer > MAX_SIDE) {
      return null;
    }
    const width = loop.outer && inner <= limit && outer <= limit ? inner
      : Math.min(limit, Math.max(1, Math.ceil(Math.sqrt(total))));
    this.seed = (this.seed + 1) & 0xffff;
    return { width, inner, outer, total, seed: loop.random ? Math.floor(Math.random() * 0x7fffffff) : this.seed };
  }

  private uniforms(loop: GpuLoop, values: number[], lists: GpuList[]): Float32Array<ArrayBuffer> {
    const count = uniformCount(loop);
    const uniforms = new Float32Array(Math.max(1, (count + 3) >> 2) * 4);
    uniforms.set(values);
    const inner = rounds(loop.inner, values);
    let at = values.length;
    for (const growth of loop.growths) {
      uniforms[at] = outerGrowth(growth, values, inner);
      uniforms[at + 1] = sum(growth.inner, values);
      at += 2;
    }
    for (const length of [...lists.map((list) => list.length), ...loop.scratch.map((index) => this.variables[index]!.size)]) {
      uniforms[at] = length;
      at += 1;
    }
    return uniforms;
  }

  /** Hands over each cell the answers name, in the order the rounds would write them. */
  private store(
    loop: GpuLoop,
    { answers, size, values }: Answer,
    put: (list: Array<string | number>, cell: number, value: number) => void,
  ): void {
    const sites = loop.sites.flatMap((site, at) => {
      const answer = answers[at];
      if (!answer) {
        return [];
      }
      const list = this.variables[loop.writes[site.list]!]!.values!;
      if (!site.linear) {
        return [{ list, answer, first: 0, outer: 0, inner: 0, linear: false }];
      }
      return [{ list, answer, linear: true, ...place(site.linear, values, size.inner) }];
    });
    const one = (site: (typeof sites)[number], turn: number, o: number, n: number) => {
      const index = site.linear ? site.first + o * site.outer + n * site.inner : site.answer[turn * 2]!;
      if (index >= 1 && index <= site.list.length && Number.isInteger(index)) {
        put(site.list, index - 1, site.linear ? site.answer[turn]! : site.answer[turn * 2 + 1]!);
      }
    };
    let turn = 0;
    for (let o = 0; o < size.outer; o += 1) {
      for (let n = 0; n < size.inner; n += 1) {
        for (const site of sites) {
          one(site, turn, o, n);
        }
        turn += 1;
      }
    }
  }
}

function total(value: Sum, values: number[], inner: number): number {
  if (typeof value === 'number') return value;
  if (value === 'rounds') return inner;
  if ('input' in value) return values[value.input]!;
  const a = total(value.a, values, inner);
  const b = total(value.b, values, inner);
  return value.op === '+' ? a + b : value.op === '-' ? a - b : a * b;
}

/** First index of a site and its steps. */
function place(line: Line, values: number[], inner: number): { first: number; outer: number; inner: number } {
  return { first: total(line.at, values, inner), outer: total(line.outer, values, inner), inner: total(line.inner, values, inner) };
}

function outerGrowth(growth: GpuLoop['growths'][number], values: number[], inner: number): number {
  return growth.entry < 0 ? 0 : sum(growth.outer, values) + inner * sum(growth.inner, values);
}

function listOf(variable: Variable, revision: number): GpuList {
  return {
    key: variable,
    revision,
    length: variable.size,
    fill(out) {
      const items = variable.values!;
      for (let at = 0; at < items.length; at += 1) {
        const item = items[at]!;
        if (typeof item === 'number') {
          out[at] = item;
        } else if (isNumber(item)) {
          out[at] = Number(item);
        } else {
          return false;
        }
      }
      return true;
    },
  };
}
