/**
 * @fileoverview Execution engine: one tick like Entry's `Entry.engine.update`, stepping each object's
 * threads in order, with threads as precompiled generators.
 */
import { Codegen, acceleratorWork, cardFunctions, parseScript, type CompileInput, type FunctionEntry, type RawBlock, type ScriptPlan } from '../compile/codegen.ts';
import { attachJsKernel, attachKernel, CALL_DEPTH_LIMIT, type KernelHandle } from '../kernel/bridge.ts';
import { planKernel, type KernelPlan } from '../kernel/plan.ts';
import { attachIntKernel, type IntKernelHandle } from '../kernel/int-bridge.ts';
import { planIntKernel, type IntKernelPlan } from '../kernel/int-plan.ts';
import type { GpuDevice } from '../gpu/device.ts';
import type { DirectDevice } from '../gpu/webgpu.ts';
import { isGpuName } from '../gpu/names.ts';
import { planGpu } from '../gpu/plan.ts';
import { GpuRunner } from '../gpu/runner.ts';
import { CollisionSystem } from '../collision/detect.ts';
import { MaskStore, type AlphaMask } from '../collision/mask.ts';
import * as cast from './cast.ts';
import {
  Entity,
  Target,
  Thread,
  Variable,
  initialEffects,
  parseFont,
  setStageSize,
  type VariableKind,
  type VoiceProps,
  type CompiledFunction,
  type DirectFunction,
  type CompiledScript,
  type Picture,
  type Project,
  type RendererLike,
  type Scene,
  type Sound,
  type StoreChange,
} from './model.ts';
import { Table } from './table.ts';
import { LIST_OPS, ThreadStop, createOps, packedListOps, type ListOps, type Ops } from './ops.ts';
import { SaveStore, functionLabel } from './save.ts';
import { Extras } from './extras.ts';
import { ExpansionBlocks, type ExpansionApi } from './expansion.ts';

/**
 * Tick rate used when the project does not declare one. Entry drives its loop
 * with `setInterval(Math.floor(1000 / Entry.FPS))`, so its real cadence sits a
 * little above the nominal number.
 */
export const DEFAULT_FPS = 64;
export const MAX_CLONES = 360;

export interface EntryProjectLike {
  objects: Array<Record<string, unknown>>;
  scenes: Array<{ id: string; name: string }>;
  variables: Array<Record<string, unknown>>;
  messages: Array<{ id: string; name: string }>;
  functions: Array<Record<string, unknown>>;
  tables?: Array<Record<string, unknown>>;
  speed?: number;
  name?: string;
  /** AI modules the work uses; `audio` shows the speech box from the start. */
  aiUtilizeBlocks?: string[];
}

/** Reads text aloud for the TTS blocks; resolves when the reading ends. */
export interface SpeechEngine {
  speak(text: string, voice: VoiceProps): Promise<void>;
  stop(): void;
  pause?(): void;
  resume?(): void;
}

/**
 * Answers the `번역` blocks. Entry asks its own papago service and takes a
 * default answer when nothing comes back within three seconds, so an
 * implementation carries its own deadline rather than leaving a script waiting.
 */
export interface Translator {
  /** The text in `target`, or an empty string where nothing could be had. */
  translate(text: string, source: string, target: string): Promise<string>;
  /** The language code the text was written in, or an empty string. */
  detect(text: string): Promise<string>;
}

/** Answers the speech recognition blocks. */
export interface SpeechRecognizer {
  /**
   * The sentence heard, '' when nothing was recognized. A timed recording keeps
   * the full `ms` before asking; otherwise the server's end-point detection
   * decides and `ms` is the limit. Rejects when the microphone cannot be used.
   */
  recognize(language: string, ms: number, timed: boolean): Promise<string>;
  hasMicrophone(): Promise<boolean>;
  /** Average input level, 0 to 255. Rejects when the microphone cannot be used. */
  volume(): Promise<number>;
  /** Ends any recording and releases the microphone. */
  stop(): void;
}

/** Measures a text box exactly the way the renderer will draw it. */
export interface TextMeasurer {
  measureTextBox(entity: Entity): { width: number; height: number } | null;
}

/** Rgba rows from the top, a canvas, or a bitmap the renderer may close. */
export type ScreenPicture = Uint8ClampedArray<ArrayBuffer> | OffscreenCanvas | HTMLCanvasElement | ImageBitmap;

export interface Renderer extends RendererLike, Partial<TextMeasurer> {
  /** Called once per project load, before any entity is added. */
  attach?(targets: Target[], scenes: Scene[]): void;
  /** Turns the renderer's fast paths on or off for the work being loaded. */
  setFastPaths?(on: boolean): void;
  /** `FRONT` · `BACK` · `FORWARD` · `BACKWARD`, as the block names them. */
  moveEntity?(entity: Entity, location: string): void;
  /**
   * The scene's entities in the order they are drawn, front-most first.
   * `오브젝트 순서 바꾸기` moves an object within that order, so a click has to
   * be looked for in it rather than in the order the work declared its objects.
   */
  drawOrder?(sceneId: string): Entity[];
  syncDialog?(entity: Entity): void;
  /** `테이블 창 열기` · `차트 창 열기` — null closes whichever window is open. */
  showTable?(table: Table | null, chart?: number | null): void;
  stamp?(entity: Entity): void;
  eraseAll?(entity: Entity): void;
  penChanged?(entity: Entity): void;
  showQuestion?(text: string): void;
  hideQuestion?(): void;
  answerSubmitted?(): string | null;
  maskFor?(pictureId: string, width: number, height: number): AlphaMask | null;
  /** Whether a text box's drawn letters cover a point of its box; null when unknown. */
  textInkAt?(entity: Entity, x: number, y: number): boolean | null;
  reset?(): void;
  setScene?(sceneId: string): void;
  /** Boost mode changed; rendering rules differ, so redraw. */
  setBoost?(on: boolean): void;
  /** Shows a picture behind every object; null takes it away. */
  showScreen?(picture: ScreenPicture | null, width: number, height: number): void;
}

export interface AudioEngine {
  play(sound: Sound, entityId: string, startMs?: number, durationMs?: number): void;
  playBgm(sound: Sound): void;
  stopBgm(): void;
  stopAll(): void;
  stopEntity(entityId: string): void;
  stopExcept(entityId: string): void;
  /** Holds what is playing where it is; `resume` picks it back up. */
  pause?(): void;
  resume?(): void;
  setVolume(volume: number): void;
  getVolume(): number;
  setSpeed(speed: number): void;
  getSpeed(): number;
}

/** Who the work is running for; `null` where nobody is signed in. */
export interface EntryUser {
  /** `아이디` — entry's `window.user.username`, unmasked. */
  id: string;
  /** `닉네임` — entry's `window.user.nickname`. */
  nickname: string;
}

/** What `아이디` and `닉네임` answer when nobody is signed in. */
export const GUEST = 'guest';

/** How often a running work writes its shared and real-time variables out. */
const STORE_FLUSH_MS = 1000;

/** `cast` for fast-path works: Entry's exact decimal operators, cached colours. */
const FAST_CAST: typeof cast = { ...cast, ...cast.exactArithmetic, hexColor: cast.hexColorCached };

/**
 * Real time a fast-path frame may spend catching up before it drops the rest of the
 * debt, so a slow tick does not turn the next frames into four ticks each.
 */
const CATCH_UP_BUDGET_MS = 12;

/** Characters of an id left in the clear. */
const KEPT = 2;

/** `abcdef` → `ab****`, the way playentry shows someone else's id. */
/** Name prefix of the objects that emulate tessvm's `$` names in vanilla Entry. */
export const COMPAT_OBJECT_PREFIX = 'tessapi';
const LEGACY_COMPAT_OBJECT_PREFIX = 'tessvm 호환';

/**
 * A vanilla-compat object; tessvm itself provides what its blocks emulate, so they never run here.
 * Object-file import renames text boxes, so the text carries the mark too.
 */
export function isCompatObject(raw: { name?: unknown; objectType?: unknown; text?: unknown; entity?: unknown }): boolean {
  if (raw.objectType !== 'textBox') return false;
  const marked = (value: unknown) =>
    typeof value === 'string' &&
    (value.startsWith(COMPAT_OBJECT_PREFIX) || value.startsWith(LEGACY_COMPAT_OBJECT_PREFIX));
  return marked(raw.name) || marked(raw.text) || marked((raw.entity as { text?: unknown } | undefined)?.text);
}

export function maskedUserId(id: string): string {
  return id.slice(0, KEPT) + '*'.repeat(Math.max(0, id.length - KEPT));
}

export interface VmOptions {
  renderer?: Renderer | null;
  audio?: AudioEngine | null;
  speech?: SpeechEngine | null;
  /** Answers the `번역` blocks; without one they answer as entry does offline. */
  translator?: Translator | null;
  /** Answers the speech recognition blocks; without one they hear nothing. */
  recognizer?: SpeechRecognizer | null;
  /** Reaches entry's `/api/expansionBlock/…`; without one the api blocks give their defaults. */
  expansionApi?: ExpansionApi | null;
  /** Function ids whose calls go to `onFunctionCall`, with their evaluated arguments. */
  reportCalls?: ReadonlySet<string>;
  /** Overrides the project's own `speed`. Leave unset to follow the project. */
  fps?: number;
  /** Stage size in entry units; entry's own stage is 480×270. */
  stageWidth?: number;
  stageHeight?: number;
  /**
   * What `boost_mode?` answers, and whether fills and text follow entry's WebGL
   * rules. Off by default.
   */
  boost?: boolean;
  deviceType?: 'desktop' | 'tablet' | 'mobile';
  touch?: boolean;
  /**
   * Who `아이디`(`get_user_name`) and `닉네임`(`get_nickname`) answer with.
   * Entry reads `window.user`, which only the site itself fills in, so a runner
   * outside it leaves this unset and both blocks answer `guest`.
   */
  user?: EntryUser | null;
  /** Hides all but the first two letters of the id. On unless turned off. */
  maskUserId?: boolean;
  /** Ticks per frame ceiling when catching up on lost time. */
  maxCatchUp?: number;
  /** Where shared and real-time variables are kept between runs. */
  store?: VariableStore | null;
  /**
   * Hands back a wasm module for the numeric functions the work can run there,
   * or null to take the javascript kernel instead. `run`·`bench` fill this in
   * from the moonbit toolchain and the page from what the server built; a run
   * with no module at all still gets the javascript one. Leave the whole option
   * unset to keep every function on the block runner's own path.
   */
  kernel?: KernelSupply | null;
  /**
   * Hands back the integer kernel module (`int-plan.ts`) for functions with
   * loops over whole numbers, or null. Unset keeps them on the block runner.
   */
  intKernel?: IntKernelSupply | null;
  /**
   * Plain-function calls, exact decimal arithmetic, bare list items and batched
   * pen fills. On unless turned off.
   */
  fastPaths?: boolean;
  /** Opens the graphics card for `$GPU` functions. Unset, they stay on the processor. */
  gpu?: (() => GpuDevice | null) | null;
  /** Opens it through WebGPU, for works that gain from it. */
  webgpu?: (() => Promise<DirectDevice | null>) | null;
}

/** What turns a kernel plan into a module this run can instantiate. */
export type KernelSupply = (plan: KernelPlan) => Uint8Array<ArrayBuffer> | WebAssembly.Module | null;

/** What turns an integer kernel plan into a module this run can instantiate. */
export type IntKernelSupply = (plan: IntKernelPlan) => Uint8Array<ArrayBuffer> | WebAssembly.Module | null;

/**
 * Standing storage for the work's shared (`isCloud`) and real-time variables.
 *
 * Entry keeps these on its server, so they hold what the last run left and
 * every player of the work sees the same value. A runner outside the site puts
 * them wherever it can — the browser's own storage — and one with nowhere to
 * put them leaves this unset, which still keeps them across a stop and start.
 */
export interface VariableStore {
  /** Value of one variable, or undefined when nothing is stored for it. */
  read(key: string): string | number | Array<{ data: string | number }> | undefined;
  write(key: string, value: string | number | Array<{ data: string | number }>): void;
  /** Takes each block's write as it happens, for a store that sends them on (real-time). */
  change?(key: string, change: StoreChange): void;
}

export type { StoreChange };

export interface VmError {
  message: string;
  blockId: string | null;
  targetId: string | null;
}

export class Vm implements Project {
  scenes: Scene[] = [];
  targets: Target[] = [];
  variables: Variable[] = [];
  messages: Array<{ id: string; name: string }> = [];
  tables: Table[] = [];
  speech: SpeechEngine | null;
  translator: Translator | null;
  recognizer: SpeechRecognizer | null;
  /** Weather, festival, disaster alert and guideline blocks. */
  expansion: ExpansionBlocks;
  /** Told of every call to a function in `reportCalls`, with its evaluated arguments. */
  onFunctionCall: ((id: string, args: unknown[]) => void) | null = null;
  readonly reportCalls: Set<string>;
  /** Functions were added to `reportCalls` since the last compile. */
  private callsStale = false;
  renderer: Renderer | null;
  audio: AudioEngine | null;
  cast: typeof cast = cast;
  /** `$TESSVM` and the names beside it — what this runner has and entry has not. */
  readonly extras = new Extras(this);
  /** `store` names the work keeps between runs (`save.ts`). */
  readonly save = new SaveStore(this);
  readonly masks: MaskStore;
  readonly collision: CollisionSystem;
  ops!: Ops;
  /** The record-based list operations, put back when a plain work loads. */
  private plainListOps!: ListOps;
  private packedOps!: ListOps;

  /** `Entry.FPS` — drives the tick step and every seconds-to-frames conversion. */
  frameRate: number;
  private boostOn: boolean;
  deviceType: 'desktop' | 'tablet' | 'mobile';
  touch: boolean;
  user: EntryUser | null;
  maskUserId: boolean;

  state: 'stop' | 'run' | 'pause' = 'stop';
  currentSceneId = '';
  /** Scene a run begins on; empty means the first one, the way entry starts. */
  private startSceneId = '';
  /** Milliseconds of running time; frozen while paused or stopped. */
  clock = 0;
  /** An accelerator work's clock also counts the time its ticks could not catch up with. */
  private realClock = false;
  frame = 0;
  answer: string | number = '';
  answerVisible = true;
  /** `Entry.container.sttValue`: the last sentence heard, its box label and visibility. */
  sttValue = '-';
  sttLabel = '음성 인식';
  sttVisible = false;
  /** `AudioUtils.isRecording` — a second recognition block returns at once while set. */
  sttListening = false;
  private sttVisibleAtLoad = false;
  question: string | null = null;
  /** Set by the renderer when the viewer submits an answer. */
  pendingAnswer: string | null = null;
  pressedKeys = new Set<number>();
  mouseX = 0;
  mouseY = 0;
  /**
   * Whether the pointer has been over the stage yet. Until then entry's canvas
   * pointer sits at the canvas's top left corner, not at the stage middle.
   */
  pointerSeen = false;
  mouseDown = false;
  clickedEntityId: string | null = null;
  /** The table whose window stands open, and when it closes itself. */
  private shownTable: Table | null = null;
  private tableCloseAt: number | null = null;
  errors: VmError[] = [];
  /** Called right after an error is recorded, for the debug panel to report it. */
  onError: ((error: VmError) => void) | null = null;

  /** `Entry.engine.projectTimer` — off until a `초시계 시작하기` block runs. */
  private timerInit = false;
  private timerPaused = false;
  private timerStart = 0;
  private timerBase = 0;
  timerVisible = false;

  /** Messages sent this frame, raised once the frame is over. */
  private pendingMessages: string[] = [];

  private scripts: CompiledScript[] = [];
  /** Builds the wasm kernel for a work, when the run was given one. */
  private kernelSupply: KernelSupply | null;
  private intKernelSupply: IntKernelSupply | null;
  /** Whether works run on the fast paths (see `VmOptions.fastPaths`). */
  readonly fastPaths: boolean;
  /** What the last `load` found it could move to wasm, for `tessvm check`. */
  kernelPlan: KernelPlan | null = null;
  /** The running kernel, or null when the work stayed on javascript. */
  kernel: KernelHandle | null = null;
  /** What the last `load` found for the integer kernel. */
  intKernelPlan: IntKernelPlan | null = null;
  /** The running integer kernel, or null. */
  intKernel: IntKernelHandle | null = null;
  private readonly openGpu: (() => GpuDevice | null) | null;
  private readonly openWebGpu: (() => Promise<DirectDevice | null>) | null;
  /** Runs the loops of `$GPU` functions, or null when the work has none. */
  gpu: GpuRunner | null = null;
  private plans: ScriptPlan[] = [];
  private targetById = new Map<string, Target>();
  private variableById = new Map<string, number>();
  private sceneById = new Map<string, Scene>();
  private lastTime = 0;
  private accumulator = 0;
  private readonly maxCatchUp: number;
  private readonly requestedFps: number | undefined;
  private store: VariableStore | null;
  /** Shared and real-time variables, the only ones the store holds. */
  private storedVars: Variable[] = [];
  /** Last text written for each stored variable, so an unmoved one is skipped. */
  private readonly written = new Map<string, string>();
  private lastStoreFlush = 0;
  unknownBlocks = new Map<string, number>();
  /** What the loaded work was compiled from; `evaluate` compiles against the same records. */
  private compileInput: CompileInput | null = null;

  constructor(options: VmOptions = {}) {
    this.renderer = options.renderer ?? null;
    this.audio = options.audio ?? null;
    this.speech = options.speech ?? null;
    this.translator = options.translator ?? null;
    this.recognizer = options.recognizer ?? null;
    this.expansion = new ExpansionBlocks(options.expansionApi ?? null);
    this.reportCalls = new Set(options.reportCalls);
    this.requestedFps = options.fps;
    this.frameRate = options.fps ?? DEFAULT_FPS;
    if (options.stageWidth && options.stageHeight) {
      setStageSize(options.stageWidth, options.stageHeight);
    }
    this.boostOn = options.boost ?? false;
    this.deviceType = options.deviceType ?? 'desktop';
    this.touch = options.touch ?? false;
    this.user = options.user ?? null;
    this.maskUserId = options.maskUserId ?? true;
    this.maxCatchUp = options.maxCatchUp ?? 4;
    this.store = options.store ?? null;
    this.kernelSupply = options.kernel ?? null;
    this.intKernelSupply = options.intKernel ?? null;
    this.fastPaths = options.fastPaths ?? true;
    this.openGpu = options.gpu ?? null;
    this.openWebGpu = options.webgpu ?? null;
    this.masks = new MaskStore(
      (key, width, height) => this.renderer?.maskFor?.(key, width, height) ?? null,
    );
    this.collision = new CollisionSystem(this.masks, (entity, x, y) =>
      this.renderer?.textInkAt?.(entity, x, y) ?? null,
    );
    this.ops = createOps(this);
    this.plainListOps = Object.fromEntries(LIST_OPS.map((name) => [name, this.ops[name]])) as ListOps;
    this.packedOps = packedListOps(this, this.plainListOps);
  }

  get stopped(): boolean {
    return this.state === 'stop';
  }

  measureTextBox(entity: Entity): { width: number; height: number } | null {
    return this.renderer?.measureTextBox?.(entity) ?? null;
  }

  // -------------------------------------------------------------------------
  //  Loading
  // -------------------------------------------------------------------------
  load(project: EntryProjectLike): void {
    // `Entry.FPS = project.speed ? project.speed : 60` — a work can ask for a
    // slower loop, and every timed block counts frames at that rate.
    this.frameRate = this.requestedFps ?? (Number(project.speed) || DEFAULT_FPS);
    this.scenes = project.scenes.map((scene) => ({ id: scene.id, name: scene.name }));
    this.sceneById = new Map(this.scenes.map((scene) => [scene.id, scene]));
    this.currentSceneId = this.firstSceneId();
    this.messages = project.messages.map((message) => ({ id: message.id, name: message.name }));
    this.tables = (project.tables ?? []).map((raw) => Table.from(raw as never));

    this.answerVisible = false;
    this.timerVisible = false;
    this.sttVisibleAtLoad = (project.aiUtilizeBlocks ?? []).includes('audio');
    this.resetStt();
    this.variables = project.variables.map((raw) => {
      const type = String(raw.variableType ?? 'variable') as VariableKind;
      const variable = new Variable(
        String(raw.id),
        String(raw.name ?? ''),
        (raw.object as string | null) ?? null,
        type,
      );
      if (type === 'answer') {
        this.answerVisible = Boolean(raw.visible);
      } else if (type === 'timer') {
        this.timerVisible = Boolean(raw.visible);
      }
      variable.isCloud = Boolean(raw.isCloud);
      variable.isRealTime = Boolean(raw.isRealTime);
      // Entry loads a `false` initial value as 0.
      variable.value = raw.value === false ? 0 : ((raw.value as string | number) ?? 0);
      variable.array = ((raw.array as Array<{ data: string | number }>) ?? []).map((item) => ({
        data: item.data,
      }));
      variable.visible = Boolean(raw.visible);
      variable.x = Number(raw.x ?? 0);
      variable.y = Number(raw.y ?? 0);
      variable.width = Number(raw.width ?? 100);
      variable.height = Number(raw.height ?? 120);
      variable.minValue = Number(raw.minValue ?? 0);
      variable.maxValue = Number(raw.maxValue ?? 100);
      return variable;
    });
    this.variableById = new Map(this.variables.map((variable, index) => [variable.id, index]));
    this.storedVars = this.variables.filter((variable) => variable.isStored);
    const store = this.store;
    for (const variable of this.storedVars) {
      variable.onStoreChange = store?.change
        ? (change) => store.change!(variable.id, change)
        : null;
    }
    this.readStore();

    this.targets = [];
    this.targetById.clear();
    project.objects.forEach((raw, index) => {
      const target = new Target(
        this,
        String(raw.id),
        String(raw.name ?? ''),
        (raw.objectType as 'sprite' | 'textBox') ?? 'sprite',
        String(raw.scene ?? this.currentSceneId),
        String(raw.rotateMethod ?? 'free'),
      );
      target.index = index;
      const sprite = (raw.sprite as { pictures?: Picture[]; sounds?: Sound[] }) ?? {};
      target.pictures = (sprite.pictures ?? []).map((picture) => ({
        id: picture.id,
        name: picture.name,
        fileurl: picture.fileurl,
        pngurl: picture.pngurl,
        dimension: picture.dimension ?? { width: 0, height: 0 },
        imageType: picture.imageType,
      }));
      target.sounds = (sprite.sounds ?? []).map((sound) => ({
        id: sound.id,
        name: sound.name,
        fileurl: sound.fileurl,
        duration: Number(sound.duration ?? 0),
      }));
      const selected = raw.selectedPictureId as string | undefined;
      target.defaultPicture =
        (selected ? target.pictures.find((picture) => picture.id === selected) : null) ??
        target.pictures[0] ??
        null;
      target.entity = this.makeEntity(target, raw.entity as Record<string, unknown>, raw);
      this.targets.push(target);
      this.targetById.set(target.id, target);
    });

    this.renderer?.setFastPaths?.(this.fastPaths);
    // Fast-path works keep list items as bare values: less memory, no record per read.
    Object.assign(this.ops, this.fastPaths ? this.packedOps : this.plainListOps);
    this.cast = this.fastPaths ? FAST_CAST : cast;
    if (this.fastPaths) {
      for (const variable of this.variables) {
        variable.pack();
      }
    }
    this.compile(project);
    this.extras.bind();
    this.save.bind(project.functions ?? []);
    this.snapshot();
    this.renderer?.attach?.(this.targets, this.scenes);
    for (const target of this.targets) {
      // The stored height stays; Entry's `setText` re-measures only the width.
      target.entity.measure(false);
      this.renderer?.addEntity(target.entity);
    }
    this.renderer?.setScene?.(this.currentSceneId);
  }

  private makeEntity(
    target: Target,
    model: Record<string, unknown> | undefined,
    raw: Record<string, unknown>,
  ): Entity {
    const entity = new Entity(target, false);
    const m = model ?? {};
    entity.x = Number(m.x ?? 0);
    entity.y = Number(m.y ?? 0);
    entity.regX = Number(m.regX ?? 0);
    entity.regY = Number(m.regY ?? 0);
    entity.scaleX = Number(m.scaleX ?? 1);
    entity.scaleY = Number(m.scaleY ?? 1);
    entity.scaleOriginX = entity.scaleX;
    entity.scaleOriginY = entity.scaleY;
    entity.rotation = Number(m.rotation ?? 0);
    entity.direction = Number(m.direction ?? 90);
    entity.width = Number(m.width ?? 0);
    entity.height = Number(m.height ?? 0);
    entity.visible = m.visible !== false;
    entity.effect = initialEffects();
    if (target.objectType === 'textBox') {
      entity.text = String(raw.text ?? m.text ?? '');
      entity.colour = String(m.colour ?? '#000000');
      entity.bgColor = String(m.bgColor ?? 'transparent');
      entity.textAlign = Number(m.textAlign ?? 0);
      entity.lineBreak = Boolean(m.lineBreak);
      entity.underLine = Boolean(m.underLine);
      entity.strike = Boolean(m.strike);
      const font = parseFont(String(m.font ?? '20px Nanum Gothic'));
      entity.fontSize = font.size;
      entity.fontFamily = font.family;
      entity.fontBold = font.bold;
      entity.fontItalic = font.italic;
    } else {
      entity.picture = target.defaultPicture;
      if (entity.picture && !entity.width) {
        entity.width = entity.picture.dimension.width;
        entity.height = entity.picture.dimension.height;
      }
    }
    return entity;
  }

  private compile(project: EntryProjectLike): void {
    const input: CompileInput = {
      objects: project.objects.map((raw) => ({
        id: String(raw.id),
        script: isCompatObject(raw) ? [] : (raw.script as string | RawBlock[][]),
      })),
      variables: this.variables.map((variable) => ({ id: variable.id, name: variable.name, objectId: variable.objectId })),
      functions: project.functions.map((fn) => ({
        id: String(fn.id),
        type: String(fn.type ?? 'normal'),
        localVariables:
          (fn.localVariables as Array<{ id: string; name: string; value: string | number }>) ?? [],
        content: fn.content as string | RawBlock[][],
      })),
      scenes: this.scenes,
      messages: this.messages,
      tables: this.tables,
      directCalls: this.fastPaths,
      fastCode: this.fastPaths,
      reportCalls: this.reportCalls,
      hoistable: this.hoistableVariables(),
    };
    this.link(input);
  }

  /** Reports calls to one more function, from the next run on. */
  reportCall(id: string): void {
    if (!this.reportCalls.has(id)) {
      this.reportCalls.add(id);
      this.callsStale = true;
    }
  }

  /** Generates the scripts and hands them to their objects. */
  private link(input: CompileInput): void {
    this.compileInput = input;
    this.realClock = acceleratorWork(input);
    this.callsStale = false;
    this.installGpu(input);
    const codegen = new Codegen(input);
    const program = codegen.compile();
    this.unknownBlocks = program.unknown;
    const factory = new Function('R', program.source) as (
      runtime: Vm,
    ) => { scripts: CompiledScript['body'][]; functions: CompiledFunction[]; direct: DirectFunction[] };
    const built = factory(this);
    // Installed first, so a kernel above it that steps aside hands the slot back to this one.
    this.installIntKernel(input, built.functions, built.direct);
    this.installKernel(input, built.functions, built.direct);
    this.plans = program.plans;
    this.scripts = program.plans.map((plan) => ({
      event: plan.event,
      filter: plan.filter,
      blockId: plan.blockId,
      body: built.scripts[plan.index]!,
    }));
    for (const target of this.targets) {
      target.scripts = [];
    }
    program.plans.forEach((plan, index) => {
      this.targets[plan.targetIndex]?.scripts.push(this.scripts[index]!);
    });
  }

  /** Plans the loops of `$GPU` functions for the card. */
  private installGpu(input: CompileInput): void {
    this.gpu?.dispose();
    this.gpu = null;
    input.gpu = null;
    if (!this.openGpu || !this.fastPaths || !input.functions.some((fn) => isGpuName(functionLabel(fn.content)))) {
      return;
    }
    // The plan and the compiler have to meet the same block objects.
    input.functions = input.functions.map((fn) => ({ ...fn, content: parseScript(fn.content) }));
    input.objects = input.objects.map((object) => ({ ...object, script: parseScript(object.script) }));
    input.gpu = planGpu(input.functions, this.variables, input.objects.flatMap((object) => (object.script as RawBlock[][]).flat()));
    this.gpu = new GpuRunner(input.gpu, this.variables, this.openGpu, this.openWebGpu);
  }

  /**
   * The functions a kernel may take over. A reported one, or one the card may
   * run with what only it calls, is emptied, which keeps it and its callers out.
   */
  private kernelFunctions(input: CompileInput): CompileInput['functions'] {
    const gpu = new Set(input.gpu?.loops.map((loop) => loop.fn));
    if (gpu.size) {
      cardFunctions(input).forEach((index) => {
        if (!input.gpu!.functions.has(index)) gpu.add(index);
      });
    }
    return this.reportCalls.size || gpu.size
      ? input.functions.map((fn, index) =>
        (this.reportCalls.has(fn.id) || gpu.has(index) ? { ...fn, content: [] } : fn))
      : input.functions;
  }

  /** Moves functions with loops over whole numbers to the integer kernel. */
  private installIntKernel(input: CompileInput, table: CompiledFunction[], direct: DirectFunction[]): void {
    this.intKernelPlan = null;
    this.intKernel = null;
    if (!this.intKernelSupply) {
      return;
    }
    const plan = planIntKernel(input.objects, this.kernelFunctions(input), this.variables);
    this.intKernelPlan = plan;
    if (!plan.roots.size) {
      return;
    }
    const wasm = this.intKernelSupply(plan);
    const handle = wasm ? attachIntKernel(wasm, plan, this.variables) : null;
    if (!handle) {
      return;
    }
    this.intKernel = handle;
    for (const index of handle.roots.keys()) {
      const plain = direct[index];
      if (plain) {
        // A dropped root hands its slot back to javascript, unless a wrapper above holds it.
        const wrapper: DirectFunction = (entity, thread, args) => {
          if (!handle.live(index)) {
            if (direct[index] === wrapper) {
              direct[index] = plain;
            }
          } else if (thread.depth + handle.depth < CALL_DEPTH_LIMIT) {
            const copyMs = handle.copyCost(index);
            if (copyMs > 0) {
              const started = performance.now();
              const result = plain(entity, thread, args);
              handle.weigh(index, performance.now() - started, copyMs);
              return result;
            }
            const result = handle.run(index, args);
            if (result !== null) {
              return result;
            }
          }
          return plain(entity, thread, args);
        };
        direct[index] = wrapper;
        continue;
      }
      const javascript = table[index];
      if (!javascript) {
        continue;
      }
      const wrapper: CompiledFunction = function* (entity, thread, args) {
        if (!handle.live(index)) {
          if (table[index] === wrapper) {
            table[index] = javascript;
          }
          return yield javascript(entity, thread, args);
        }
        if (thread.depth + handle.depth < CALL_DEPTH_LIMIT) {
          const copyMs = handle.copyCost(index);
          if (copyMs > 0) {
            const started = performance.now();
            const result = yield javascript(entity, thread, args);
            handle.weigh(index, performance.now() - started, copyMs);
            return result;
          }
          const result = handle.run(index, args);
          if (result !== null) {
            return result;
          }
        }
        return yield javascript(entity, thread, args);
      };
      table[index] = wrapper;
    }
  }

  /**
   * Moves the numeric functions a work spends its frame in over to wasm.
   *
   * Nothing here changes what the work does: a call that the kernel cannot
   * finish the same way entry would leaves its mark, and the javascript body
   * runs instead on data the kernel never wrote to.
   */
  private installKernel(input: CompileInput, table: CompiledFunction[], direct: DirectFunction[]): void {
    this.kernelPlan = null;
    this.kernel = null;
    if (!this.kernelSupply) {
      return;
    }
    const plan = planKernel(input.objects, this.kernelFunctions(input), this.variables);
    this.kernelPlan = plan;
    if (!plan.roots.size) {
      return;
    }
    // Wasm where the run was given one, and the same functions in javascript
    // where it was not — a page on someone else's site has no toolchain behind
    // it, and the boxing is worth losing either way. Fast-path works stay in
    // javascript, whose arithmetic matches their exact decimal operators.
    const wasm = this.fastPaths ? null : this.kernelSupply(plan);
    const handle = (wasm && attachKernel(wasm, plan, this.variables)) ??
      attachJsKernel(plan, this.variables, this.fastPaths);
    if (!handle) {
      return;
    }
    this.kernel = handle;
    const directOnly = Boolean(input.directCalls);
    for (const [index, root] of handle.roots) {
      const plain = direct[index];
      if (plain) {
        // A kernel that has stopped for good hands the slot back to javascript.
        direct[index] = (entity, thread, args) => {
          if (!handle.live) {
            direct[index] = plain;
          } else if (thread.depth + handle.depth < CALL_DEPTH_LIMIT) {
            const numbers = kernelArgs(args, root.arity);
            if (numbers) {
              const result = handle.run(index, numbers);
              if (result !== null) {
                return result;
              }
            }
          }
          return plain(entity, thread, args);
        };
        continue;
      }
      const javascript = table[index];
      if (!javascript) {
        continue;
      }
      table[index] = function* (entity, thread, args) {
        if (directOnly && !handle.live) {
          table[index] = javascript;
          return yield javascript(entity, thread, args);
        }
        // Entry ends a call chain this deep, and the kernel's own chain has to
        // fit inside what is left of it.
        if (thread.depth + handle.depth < CALL_DEPTH_LIMIT) {
          const numbers: number[] = [];
          let numeric = true;
          for (let at = 0; at < root.arity; at += 1) {
            const raw = args?.[at];
            if (typeof raw === 'number' ? !Number.isFinite(raw) : !cast.isNumber(raw)) {
              numeric = false;
              break;
            }
            numbers.push(cast.num(raw));
          }
          if (numeric) {
            const result = handle.run(index, numbers);
            if (result !== null) {
              return result;
            }
          }
        }
        return yield javascript(entity, thread, args);
      };
    }
  }

  /**
   * Works out one value block for an object as the work stands now. A block
   * that waits (an api answer, a timer) is stepped again every frame until it
   * is done or `timeoutMs` has gone by, which gives undefined.
   */
  async evaluate(block: RawBlock, targetId: string, timeoutMs = 5000): Promise<unknown> {
    const target = this.targetOf(targetId);
    if (!target || !this.compileInput) {
      return undefined;
    }
    const source = new Codegen(this.compileInput).compileProbe(block);
    const built = (new Function('R', source) as (runtime: Vm) => { scripts: CompiledScript['body'][] })(this);
    const thread = new Thread(target, target.entity, {
      event: 'probe',
      filter: null,
      blockId: String(block.id ?? ''),
      body: built.scripts[0]!,
    });
    const until = Date.now() + timeoutMs;
    thread.step();
    while (!thread.done && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 16));
      thread.step();
    }
    return thread.done ? thread.state.result : undefined;
  }

  /**
   * Starts one stack of blocks in an object while the work runs, the way a hat
   * would: it gets a thread of its own and carries on with everything else.
   * An editor uses it to run a stack in a session that is already going.
   */
  runStack(stack: RawBlock[], targetId: string, extraFunctions: FunctionEntry[] = []): boolean {
    const body = this.compileStack(stack, extraFunctions);
    return body ? this.startStack(body, targetId, String(stack[0]?.id ?? '')) : false;
  }

  /**
   * Compiles one stack against the loaded work, once, for `startStack` to run
   * as often as it is asked. Functions the stack calls that the running work
   * does not have (the compiler's own helpers, most often) come along.
   */
  compileStack(stack: RawBlock[], extraFunctions: FunctionEntry[] = []): CompiledScript['body'] | null {
    if (!this.compileInput) {
      return null;
    }
    const input = extraFunctions.length
      ? { ...this.compileInput, functions: [...this.compileInput.functions, ...extraFunctions] }
      : this.compileInput;
    const source = new Codegen(input).compileStackProbe(stack);
    const built = (new Function('R', source) as (runtime: Vm) => { scripts: CompiledScript['body'][] })(this);
    return built.scripts[0] ?? null;
  }

  /**
   * Starts a compiled stack in an object: its first step runs right away,
   * then it carries on frame by frame with everything else.
   */
  startStack(body: CompiledScript['body'], targetId: string, blockId = ''): boolean {
    const target = this.targetOf(targetId);
    if (!target) {
      return false;
    }
    const thread = new Thread(target, target.entity, { event: 'probe', filter: null, blockId, body });
    thread.step();
    if (!thread.done) {
      target.threads.push(thread);
    }
    return true;
  }

  /** Generated source, for `tessvm build --emit-js` and for debugging. */
  compiledSource(project: EntryProjectLike): string {
    const input: CompileInput = {
      objects: project.objects.map((raw) => ({
        id: String(raw.id),
        script: isCompatObject(raw) ? [] : (raw.script as string | RawBlock[][]),
      })),
      variables: this.variables.map((variable) => ({ id: variable.id, name: variable.name, objectId: variable.objectId })),
      functions: project.functions.map((fn) => ({
        id: String(fn.id),
        type: String(fn.type ?? 'normal'),
        localVariables:
          (fn.localVariables as Array<{ id: string; name: string; value: string | number }>) ?? [],
        content: fn.content as string | RawBlock[][],
      })),
      scenes: this.scenes,
      messages: this.messages,
      tables: this.tables,
      directCalls: this.fastPaths,
      fastCode: this.fastPaths,
      reportCalls: this.reportCalls,
      hoistable: this.hoistableVariables(),
    };
    return new Codegen(input).compile().source;
  }

  /** Plain global variables: no list, cloud, real-time, slide or special-name variable. */
  private hoistableVariables(): Set<number> {
    return new Set(
      this.variables.flatMap((v, index) =>
        !v.isList && v.objectId === null && !v.isCloud && !v.isRealTime && !v.isSlide &&
        !/^(?:\$|\?\?|\?!|!!)/.test(v.name)
          ? [index]
          : [],
      ),
    );
  }

  // -------------------------------------------------------------------------
  //  Lookup
  // -------------------------------------------------------------------------
  targetOf(id: string): Target | null {
    return this.targetById.get(id) ?? null;
  }

  entityOf(id: string): Entity | null {
    return this.targetById.get(id)?.entity ?? null;
  }

  /**
   * The entity a press at these stage coordinates lands on, or null.
   *
   * Entry reads the stage's own display list to find what was clicked, so an
   * object that `오브젝트 순서 바꾸기` moved to the front takes the click from
   * whatever it now covers. The renderer holds that list; the order the work
   * declared its objects in stands in only while there is no renderer to ask.
   */
  entityAtPoint(worldX: number, worldY: number): Entity | null {
    const scene = this.currentSceneId;
    const drawn = this.renderer?.drawOrder?.(scene);
    const order = drawn?.length
      ? drawn
      : this.targets
          .filter((target) => target.sceneId === scene)
          .flatMap((target) => [target.entity, ...target.clones]);
    for (const entity of order) {
      if (this.collision.touchingMouse(entity, worldX, worldY)) {
        return entity;
      }
    }
    return null;
  }

  /** Hat blocks that answer a press on the object itself. */
  private static readonly CLICK_EVENTS = ['when_object_click', 'when_object_click_canceled'];

  /**
   * Whether a press at these stage coordinates would start a script. The page
   * shows the reader a pointer over such a spot; a work that is not running has
   * none, since nothing would answer the press.
   */
  clickableAt(worldX: number, worldY: number): boolean {
    if (this.state !== 'run') {
      return false;
    }
    const entity = this.entityAtPoint(worldX, worldY);
    return Boolean(
      entity?.target.scripts.some((script) => Vm.CLICK_EVENTS.includes(script.event)),
    );
  }

  variableAt(index: number, entity: Entity): Variable | null {
    const shared = this.variables[index];
    if (!shared) {
      return null;
    }
    if (shared.objectId && entity.isClone) {
      return entity.localVars?.[index] ?? shared;
    }
    return shared;
  }

  sceneOf(id: string): Scene | null {
    return this.sceneById.get(id) ?? null;
  }

  currentTargets(): Target[] {
    const scene = this.currentSceneId;
    return this.targets.filter((target) => target.sceneId === scene);
  }

  // -------------------------------------------------------------------------
  //  Shared and real-time variables
  // -------------------------------------------------------------------------
  /**
   * Puts back what the store holds, over the values the work was saved with.
   * With `key`, only that variable.
   */
  readStore(key?: string): void {
    if (key === undefined) {
      this.written.clear();
    } else {
      this.written.delete(key);
    }
    if (!this.store) {
      return;
    }
    for (const variable of this.storedVars) {
      if (key !== undefined && variable.id !== key) {
        continue;
      }
      const saved = this.store.read(variable.id);
      if (saved === undefined) {
        continue;
      }
      // `written` takes the shape `flushStore` compares, without the store's own keys.
      if (variable.isList && Array.isArray(saved)) {
        const items = saved.map((item) => ({ data: item.data }));
        variable.array = items;
        variable.touch();
        this.written.set(variable.id, JSON.stringify(items));
      } else if (!variable.isList && !Array.isArray(saved)) {
        variable.value = saved;
        variable.touch();
        this.written.set(variable.id, JSON.stringify(saved));
      }
    }
  }

  /**
   * Hands the store every shared or real-time variable that moved since the
   * last write. Called on a beat while the work runs and once more when it
   * stops, so the value that outlives the run is the one the work left.
   * With `key`, only that variable.
   */
  flushStore(key?: string): void {
    if (!this.store) {
      return;
    }
    for (const variable of this.storedVars) {
      if (key !== undefined && variable.id !== key) {
        continue;
      }
      const value = variable.isList
        ? variable.array.map((item) => ({ data: item.data }))
        : variable.value;
      const text = JSON.stringify(value);
      if (this.written.get(variable.id) === text) {
        continue;
      }
      this.written.set(variable.id, text);
      this.store.write(variable.id, value);
    }
  }

  // -------------------------------------------------------------------------
  //  Running
  // -------------------------------------------------------------------------
  private snapshot(): void {
    for (const variable of this.variables) {
      variable.takeSnapshot();
    }
    for (const target of this.targets) {
      takeEntitySnapshot(target.entity);
    }
  }

  start(): void {
    if (this.state === 'run') {
      return;
    }
    if (this.state === 'pause') {
      this.state = 'run';
      this.lastTime = 0;
      // `Entry.Utils.recoverSoundInstances` — what was held goes on from there.
      this.audio?.resume?.();
      this.speech?.resume?.();
      return;
    }
    if (this.callsStale && this.compileInput) {
      this.link(this.compileInput);
    }
    this.reset();
    this.state = 'run';
    this.clock = 0;
    this.lastStoreFlush = 0;
    this.frame = 0;
    this.lastTime = 0;
    this.accumulator = 0;
    this.clearTimer();
    this.extras.started();
    // What was kept goes back in before the first block runs, the way the save
    // manager puts it back every time the work is played.
    this.save.started();
    this.fireEvent('start');
    // A run the editor starts on a later scene also counts as that scene starting.
    if (this.currentSceneId !== (this.scenes[0]?.id ?? '')) this.fireEvent('when_scene_start');
  }

  stop(): void {
    this.state = 'stop';
    this.pendingMessages = [];
    this.flushStore();
    for (const target of this.targets) {
      for (const thread of target.threads) {
        thread.stop();
      }
      target.threads = [];
    }
    this.audio?.stopAll();
    this.audio?.stopBgm();
    this.speech?.stop();
    this.recognizer?.stop();
    this.sttListening = false;
    // Stopping out of a pause has to lift the pause as well: nothing is being
    // held any more, and an audio context left suspended makes the next run
    // silent all the way through.
    this.audio?.resume?.();
    this.speech?.resume?.();
    this.clearQuestion();
    this.extras.stopped();
  }

  pause(): void {
    if (this.state === 'run') {
      // The clock stops with the engine, so the project timer stops with it too.
      this.state = 'pause';
      // `Entry.engine.togglePause` holds the sounds rather than ending them.
      this.audio?.pause?.();
      this.speech?.pause?.();
    }
  }

  /** Puts every entity, clone and variable back to its saved state. */
  reset(): void {
    for (const target of this.targets) {
      for (const clone of target.clones.slice()) {
        this.renderer?.removeEntity(clone);
      }
      target.clones = [];
      target.threads = [];
      this.resetEntity(target.entity);
    }
    this.gpu?.reset();
    for (const variable of this.variables) {
      variable.loadSnapshot();
    }
    this.answer = '';
    this.resetStt();
    this.errors = [];
    this.pendingMessages = [];
    this.openTable(null);
    this.currentSceneId = this.firstSceneId();
    this.audio?.setVolume(1);
    this.audio?.setSpeed(1);
    this.clearTimer();
    this.renderer?.setScene?.(this.currentSceneId);
    this.clearQuestion();
  }

  /** The speech box as a run starts: `sttValue.loadSnapshot`. */
  private resetStt(): void {
    this.sttValue = '-';
    this.sttLabel = '음성 인식';
    this.sttVisible = this.sttVisibleAtLoad;
    this.sttListening = false;
  }

  /** Drives the engine from a real timestamp, keeping a fixed 60 Hz tick. */
  advance(timestamp: number): void {
    if (this.state !== 'run') {
      this.lastTime = timestamp;
      return;
    }
    const step = 1000 / this.frameRate;
    // The first frame of a run owes exactly one tick; `timestamp - (timestamp - step)` can round below it.
    const elapsed = this.lastTime ? timestamp - this.lastTime : step;
    const owed = this.accumulator + elapsed;
    this.accumulator += Math.min(elapsed, step * this.maxCatchUp);
    this.lastTime = timestamp;
    let ticks = 0;
    const began = this.fastPaths ? performance.now() : 0;
    // A throw from outside a script — the renderer, the collision store, a lost
    // webgl context — used to leave the frame driver. The driver queues the next
    // frame before this one runs, so nothing stopped: the work froze on its last
    // painted frame and threw again every frame, with nothing said about it.
    try {
      while (this.accumulator >= step && ticks < this.maxCatchUp) {
        this.accumulator -= step;
        this.tick(step);
        ticks += 1;
        if (this.state !== 'run') {
          break;
        }
        if (this.fastPaths && performance.now() - began > CATCH_UP_BUDGET_MS) {
          this.accumulator = Math.min(this.accumulator, step);
          break;
        }
      }
      if (this.realClock) {
        this.clock += Math.max(0, owed - this.accumulator - ticks * step);
      }
      this.renderer?.flush();
    } catch (error) {
      this.fail(error);
    }
  }

  /**
   * Ends the run on a failure that is not one script's — the frame itself could
   * not be finished, so there is nothing to carry on with. Reported the same way
   * a script error is, which is what puts it on screen.
   */
  fail(error: unknown, blockId: string | null = null, targetId: string | null = null): void {
    const record: VmError = {
      message: error instanceof Error ? error.message : String(error),
      blockId,
      targetId,
    };
    this.errors.push(record);
    this.stop();
    // The message alone rarely says where a frame-level throw came from, and the
    // host only gets the message; the console keeps the stack.
    console.error('[tessvm] 프레임을 끝내지 못했습니다', error);
    this.onError?.(record);
  }

  /** One engine frame. */
  tick(deltaMs = 1000 / this.frameRate): void {
    this.clock += deltaMs;
    this.frame += 1;
    // `Entry.engine.setTimeout` — a window opened for so many seconds closes
    // itself, and the engine's own clock is what counts them.
    if (this.tableCloseAt !== null && this.clock >= this.tableCloseAt) {
      this.openTable(null);
    }
    if (this.clock - this.lastStoreFlush >= STORE_FLUSH_MS) {
      this.lastStoreFlush = this.clock;
      this.flushStore();
    }
    this.collision.beginFrame();
    const scene = this.currentSceneId;
    const targets = this.targets;
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!;
      if (target.sceneId !== scene) {
        continue;
      }
      const threads = target.threads;
      for (let j = 0; j < threads.length; j += 1) {
        const thread = threads[j]!;
        if (thread.done) {
          threads.splice(j, 1);
          j -= 1;
          continue;
        }
        this.runThread(thread);
      }
    }
    this.gpu?.publish();
    this.extras.frame();
    this.flushMessages();
  }

  private runThread(thread: Thread): void {
    try {
      thread.step();
    } catch (error) {
      thread.done = true;
      if (error instanceof ThreadStop) {
        // The script asked to end itself; that is not a failure.
        return;
      }
      const record: VmError = {
        message: error instanceof Error ? error.message : String(error),
        blockId: thread.script.blockId,
        targetId: thread.target.id,
      };
      this.errors.push(record);
      this.onError?.(record);
    }
  }

  // -------------------------------------------------------------------------
  //  Events
  // -------------------------------------------------------------------------
  /** Starts every matching script on every entity of the current scene. */
  /**
   * What `부스트 모드인가?` returns, and in Entry the renderer switch (`GEHelper.isWebGL` in
   * `setBasicPaint`), so the renderer is told on change too.
   */
  get boost(): boolean {
    return this.boostOn;
  }

  set boost(on: boolean) {
    if (this.boostOn === on) {
      return;
    }
    this.boostOn = on;
    this.renderer?.setBoost?.(on);
  }

  fireEvent(event: string, filter?: string): Thread[] {
    if (this.state !== 'run' && event !== 'start') {
      return [];
    }
    const started: Thread[] = [];
    for (const target of this.targets) {
      if (target.sceneId !== this.currentSceneId) {
        continue;
      }
      target.forEachEntity((entity) => {
        started.push(...this.startScripts(target, entity, event, filter));
      });
    }
    return started;
  }

  /**
   * `신호 보내기` — `message_cast` hands the raise to `setTimeout`, so entry
   * starts the receivers after the frame that sent it, not inside it. Anything
   * the sender does next in that frame — a scene restart above all — therefore
   * happens before a single receiver exists. `신호 보내고 기다리기` raises on
   * the spot instead, which is why only this one is queued.
   */
  queueMessage(id: string): void {
    this.pendingMessages.push(id);
  }

  /** Raises the frame's queued messages, on the scene the frame ended in. */
  private flushMessages(): void {
    if (!this.pendingMessages.length) {
      return;
    }
    const queued = this.pendingMessages;
    this.pendingMessages = [];
    for (const id of queued) {
      this.fireEvent('when_message_cast', id);
    }
  }

  /** Same, but only for the one entity that the event happened to. */
  fireEventOn(event: string, entity: Entity, filter?: string): Thread[] {
    if (this.state !== 'run') {
      return [];
    }
    return this.startScripts(entity.target, entity, event, filter);
  }

  private startScripts(target: Target, entity: Entity, event: string, filter?: string): Thread[] {
    const started: Thread[] = [];
    for (const script of target.scripts) {
      if (script.event !== event) {
        continue;
      }
      if (filter !== undefined && script.filter !== null && script.filter !== filter) {
        continue;
      }
      const thread = new Thread(target, entity, script);
      target.threads.push(thread);
      started.push(thread);
    }
    return started;
  }

  /**
   * `Entry.Code.clearExecutorsByEntity` — the threads are only marked ended;
   * `tick` drops them on its next pass. Splicing here would pull the threads
   * behind them into slots the running loop has already gone past, so those
   * would sit out the frame — a whole batch of clones deleting themselves
   * would then need one frame per pair instead of one frame in total.
   */
  stopThreadsOf(entity: Entity): void {
    for (const thread of entity.target.threads) {
      if (thread.entity === entity) {
        thread.stop();
      }
    }
  }

  // -------------------------------------------------------------------------
  //  Scenes and clones
  // -------------------------------------------------------------------------
  /**
   * Picks the scene a run starts on, by id or by name. An editor runs the
   * scene being worked on; a player leaves this alone and starts at the first.
   */
  setStartScene(scene: string | null | undefined): void {
    const wanted = String(scene ?? '');
    const found = this.sceneById.has(wanted)
      ? wanted
      : this.scenes.find((candidate) => candidate.name === wanted)?.id ?? '';
    this.startSceneId = found;
    if (this.state === 'stop') this.currentSceneId = this.firstSceneId();
  }

  private firstSceneId(): string {
    return this.redirectScene(this.sceneById.has(this.startSceneId) ? this.startSceneId : this.scenes[0]?.id ?? '');
  }

  private sceneRedirects = new Map<string, string>();

  /** Scenes that are entered as another scene instead, by id. Empty by default. */
  setSceneRedirects(redirects: Record<string, string>): void {
    this.sceneRedirects = new Map(
      Object.entries(redirects).filter(([from, to]) => from !== to && this.sceneById.has(from) && this.sceneById.has(to)),
    );
    if (this.state === 'stop') {
      this.currentSceneId = this.firstSceneId();
      this.renderer?.setScene?.(this.currentSceneId);
    }
  }

  /** Follows redirects; a cycle stops after one pass over them. */
  private redirectScene(id: string): string {
    for (let hops = 0; hops < this.sceneRedirects.size; hops += 1) {
      const next = this.sceneRedirects.get(id);
      if (next === undefined) break;
      id = next;
    }
    return id;
  }

  /** Called with the new scene's id whenever the running work moves to another scene. */
  onSceneChange: ((id: string) => void) | null = null;

  selectScene(id: string): void {
    const scene = this.sceneById.get(this.redirectScene(id));
    if (!scene || scene.id === this.currentSceneId) {
      if (scene) {
        this.resetSceneDuringRun(scene.id);
      }
      return;
    }
    this.resetSceneDuringRun(this.currentSceneId);
    this.currentSceneId = scene.id;
    // `Entry.scene.selectScene` — leaving a scene silences the sounds it left
    // running. The scripts that started them are gone with the scene, so
    // nothing is left that could stop them later. Background music carries
    // over: entry files it apart from the sounds this clears.
    if (this.state === 'run') {
      this.audio?.stopAll();
      this.speech?.stop();
    }
    this.renderer?.setScene?.(scene.id);
    this.onSceneChange?.(scene.id);
  }

  /**
   * `Entry.container.resetSceneDuringRun` — leaving a scene puts its objects
   * back the way they started: snapshot restored, effects and pen cleared,
   * clones gone, scripts stopped.
   */
  private resetSceneDuringRun(sceneId: string): void {
    for (const target of this.targets) {
      if (target.sceneId !== sceneId) {
        continue;
      }
      for (const thread of target.threads) {
        thread.stop();
      }
      target.threads = [];
      for (const clone of target.clones.slice()) {
        clone.removeClone();
      }
      this.resetEntity(target.entity);
    }
    // `Entry.stage.hideInputField` — the script that asked is gone with the
    // scene, so the box it was waiting on goes with it.
    this.clearQuestion();
  }

  /**
   * `DataTable.showTable` — puts a table's window up, or takes it down with
   * null. Entry's block does not hold the script while the window stands; a
   * window opened for a number of seconds closes itself when they are up.
   */
  openTable(table: Table | null, seconds?: number, chart: number | null = null): void {
    this.shownTable = table;
    this.tableCloseAt = table && seconds ? this.clock + seconds * 1000 : null;
    this.renderer?.showTable?.(table, table ? chart : null);
  }

  /** Takes down the `묻고 기다리기` box and the answer it was waiting for. */
  private clearQuestion(): void {
    this.question = null;
    this.pendingAnswer = null;
    this.renderer?.hideQuestion?.();
  }

  /** `Entry.EntityObject.reset` — snapshot back, effects and drawings gone. */
  private resetEntity(entity: Entity): void {
    loadEntitySnapshot(entity);
    entity.effect = initialEffects();
    entity.dialog = null;
    entity.brush = null;
    entity.paint = null;
    entity.stamps = [];
    this.renderer?.syncDialog?.(entity);
    this.renderer?.eraseAll?.(entity);
    entity.touch();
  }

  addClone(target: Target, source: Entity): Entity | null {
    if (target.clones.length > MAX_CLONES) {
      return null;
    }
    const clone = target.addClone(source);
    if (source.localVars) {
      clone.localVars = source.localVars.map((variable) =>
        variable ? cloneVariable(variable) : undefined,
      );
    } else {
      clone.localVars = this.variables.map((variable) =>
        variable.objectId === target.id ? cloneVariable(variable) : undefined,
      );
    }
    this.startScripts(target, clone, 'when_clone_start');
    return clone;
  }

  // -------------------------------------------------------------------------
  //  Timer
  // -------------------------------------------------------------------------
  /** Back to the state a freshly loaded project has: stopped and reading 0. */
  clearTimer(): void {
    this.timerInit = false;
    this.timerPaused = false;
    this.timerBase = 0;
    this.timerStart = 0;
  }

  /** `초시계 시작하기` — starts it the first time, resumes it after a stop. */
  startTimer(): void {
    if (!this.timerInit) {
      this.timerInit = true;
      this.timerPaused = false;
      this.timerBase = 0;
      this.timerStart = this.clock;
      return;
    }
    if (this.timerPaused) {
      this.timerStart = this.clock - this.timerBase;
      this.timerPaused = false;
    }
  }

  /** `초시계 정지하기`. */
  pauseTimer(): void {
    if (this.timerInit && !this.timerPaused) {
      this.timerBase = this.clock - this.timerStart;
      this.timerPaused = true;
    }
  }

  /**
   * `Entry.engine.resetTimer` — does nothing before the timer has been started
   * once, and resetting a stopped timer puts it back to "never started".
   */
  resetTimer(): void {
    if (!this.timerInit) {
      return;
    }
    const wasPaused = this.timerPaused;
    this.timerBase = 0;
    this.timerStart = this.clock;
    if (wasPaused) {
      this.timerInit = false;
    }
  }

  timerValue(): number {
    if (!this.timerInit) {
      return 0;
    }
    const elapsed = this.timerPaused ? this.timerBase : this.clock - this.timerStart;
    return Math.max(elapsed / 1000, 0);
  }
}

interface EntitySnapshot {
  x: number;
  y: number;
  regX: number;
  regY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  direction: number;
  width: number;
  height: number;
  visible: boolean;
  picture: Picture | null;
  text: string;
  textAlign: number;
  lineBreak: boolean;
  fontSize: number;
  fontBold: boolean;
  fontItalic: boolean;
  underLine: boolean;
  strike: boolean;
}

const snapshots = new WeakMap<Entity, EntitySnapshot>();

function takeEntitySnapshot(entity: Entity): void {
  snapshots.set(entity, {
    x: entity.x,
    y: entity.y,
    regX: entity.regX,
    regY: entity.regY,
    scaleX: entity.scaleX,
    scaleY: entity.scaleY,
    rotation: entity.rotation,
    direction: entity.direction,
    width: entity.width,
    height: entity.height,
    visible: entity.visible,
    picture: entity.picture,
    text: entity.text,
    textAlign: entity.textAlign,
    lineBreak: entity.lineBreak,
    fontSize: entity.fontSize,
    fontBold: entity.fontBold,
    fontItalic: entity.fontItalic,
    underLine: entity.underLine,
    strike: entity.strike,
  });
}

function loadEntitySnapshot(entity: Entity): void {
  const saved = snapshots.get(entity);
  if (!saved) {
    return;
  }
  Object.assign(entity, saved);
  // The text is unchanged, so only the width is re-measured; the height is the stored value.
  entity.measure(false);
  entity.scaleOriginX = saved.scaleX;
  entity.scaleOriginY = saved.scaleY;
  entity.effect = initialEffects();
  entity.flip = false;
  entity.collision = 0;
}

function cloneVariable(source: Variable): Variable {
  const copy = new Variable(source.id, source.name, source.objectId, source.kind);
  copy.isCloud = source.isCloud;
  copy.isRealTime = source.isRealTime;
  copy.value = source.value;
  copy.array = source.array.map((item) => ({ data: item.data }));
  if (source.values) {
    copy.pack();
  }
  copy.visible = source.visible;
  copy.x = source.x;
  copy.y = source.y;
  copy.minValue = source.minValue;
  copy.maxValue = source.maxValue;
  return copy;
}

/** A kernel call's arguments as numbers, or null when one of them is not a number. */
function kernelArgs(args: unknown[] | undefined, arity: number): number[] | null {
  const numbers: number[] = [];
  for (let at = 0; at < arity; at += 1) {
    const raw = args?.[at];
    if (typeof raw === 'number' ? !Number.isFinite(raw) : !cast.isNumber(raw)) {
      return null;
    }
    numbers.push(cast.num(raw));
  }
  return numbers;
}
