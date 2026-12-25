/**
 * @fileoverview State model of a running work, after Entry's `EntityObject`, `EntryObject` and
 * `Variable`. Changes only mark `dirty`; the renderer applies them once per frame.
 */
import { clamp, mod, num, parseNumber } from './cast.ts';

/** Entry's own stage: 480×270 units drawn onto a 640×360 canvas. */
export const DEFAULT_STAGE_WIDTH = 480;
export const DEFAULT_STAGE_HEIGHT = 270;
/**
 * How many canvas pixels one stage unit covers. Entry puts the stage container
 * at `scale = 640/480`, and the pixel collision test rasterises in that space,
 * so keeping the ratio keeps collisions identical at any stage size.
 */
export const WORLD_SCALE = 4 / 3;

/** The stage the whole runtime measures against. One project, one stage. */
export interface StageMetrics {
  /** Stage units across, e.g. 480 — coordinates run -width/2 … width/2. */
  width: number;
  height: number;
  halfWidth: number;
  halfHeight: number;
  /** Canvas pixels per stage unit. */
  scale: number;
  worldWidth: number;
  worldHeight: number;
}

function metrics(width: number, height: number): StageMetrics {
  return {
    width,
    height,
    halfWidth: width / 2,
    halfHeight: height / 2,
    scale: WORLD_SCALE,
    worldWidth: width * WORLD_SCALE,
    worldHeight: height * WORLD_SCALE,
  };
}

export const stage: StageMetrics = metrics(DEFAULT_STAGE_WIDTH, DEFAULT_STAGE_HEIGHT);

/**
 * Resizes the stage. Everything that measures the stage — collisions, walls,
 * dialog clamping, monitors, the renderer — reads `stage`, so this is the only
 * place the size lives.
 */
export function setStageSize(width: number, height: number): StageMetrics {
  Object.assign(stage, metrics(Math.max(1, Math.round(width)), Math.max(1, Math.round(height))));
  return stage;
}

/** `Entry.Utils.COLLISION`. */
export const COLLISION = { NONE: 0, UP: 1, RIGHT: 2, LEFT: 3, DOWN: 4 } as const;

export interface Picture {
  id: string;
  name: string;
  fileurl: string;
  /**
   * The same costume as a raster image, where one sits next to the vector one.
   * Entry keeps both for a drawing made in its own editor and its runner always
   * takes this; tessvm takes the vector unless it is too big or turned off.
   */
  pngurl?: string;
  dimension: { width: number; height: number };
  imageType?: string;
}

export interface Sound {
  id: string;
  name: string;
  fileurl: string;
  duration: number;
}

export interface Effects {
  blur: number;
  hue: number;
  hsv: number;
  brightness: number;
  contrast: number;
  saturation: number;
  alpha: number;
}

export function initialEffects(): Effects {
  return { blur: 0, hue: 0, hsv: 0, brightness: 0, contrast: 0, saturation: 0, alpha: 1 };
}

export interface BrushState {
  color: string;
  thickness: number;
  opacity: number;
  stop: boolean;
  /**
   * When the entity first reached for this pen. Entry makes a pen's shape at
   * that moment and slides it under the entity, so the pen started later ends
   * up in front of the one started earlier.
   */
  started: number;
  /** Points laid down since the last move, in entry coordinates. */
  path: number[];
  /** Finished strokes, each `{color, thickness, opacity, points}`. */
  strokes: Stroke[];
  fill: boolean;
}

/**
 * Width a pen piece is drawn at. A canvas ignores a line width that is not a
 * positive finite number and keeps the last one set in the same shape (1 at
 * its start), so Entry draws such a pen at the width of its previous piece.
 */
export function strokeWidth(state: BrushState): number {
  const width = state.thickness;
  if (width > 0 && Number.isFinite(width)) {
    return width;
  }
  return state.strokes.length ? state.strokes[state.strokes.length - 1]!.thickness : 1;
}

export interface Stroke {
  color: string;
  thickness: number;
  opacity: number;
  points: number[];
  fill: boolean;
}

/** What a canvas draws with when it refuses a font string outright. */
const CANVAS_DEFAULT_FONT = { size: 10, family: 'sans-serif' };

/**
 * `Entry.EntityObject.setFont` — `"bold italic 20px Nanum Gothic"`. The size can
 * be fractional, so it is read with `parseFloat`, not a digit pattern.
 *
 * A size that does not read as a number is kept by entry as `NaN`
 * (`setFontSize(parseFloat(...))`, whose default only covers `undefined`), and
 * the canvas then refuses the whole declaration and draws in its own face. Such
 * a font resolves to that face here rather than to entry's 20px default.
 */
export function parseFont(font: string): {
  size: number;
  family: string;
  bold: boolean;
  italic: boolean;
} {
  const parts = String(font ?? '').trim().split(/\s+/).filter(Boolean);
  let bold = false;
  let italic = false;
  while (parts.length && (parts[0] === 'bold' || parts[0] === 'italic')) {
    if (parts[0] === 'bold') {
      bold = true;
    } else {
      italic = true;
    }
    parts.shift();
  }
  const token = parts.shift();
  const size = parseFloat(token ?? '');
  if (token !== undefined && Number.isNaN(size)) {
    return { ...CANVAS_DEFAULT_FONT, bold: false, italic: false };
  }
  const family = parts.join(' ').trim() || 'Nanum Gothic';
  return { size: size || 20, family, bold, italic };
}

export interface VoiceProps {
  speaker: string;
  speed: number;
  pitch: number;
  volume: number;
}

export interface DialogState {
  message: string;
  mode: 'speak' | 'think' | 'ask';
}

/** Shared id → name → 1-based index lookup for costumes and sounds. */
function lookup<T extends { id: string; name: string }>(items: T[], value: unknown): T | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const key = String(value).trim();
  for (const item of items) {
    if (item.id === key) {
      return item;
    }
  }
  for (const item of items) {
    if (item.name === key) {
      return item;
    }
  }
  const index = parseNumber(key);
  if (index !== false && Number(index) > 0 && Number(index) <= items.length) {
    return items[Number(index) - 1] ?? null;
  }
  return null;
}

let entitySeq = 0;

/** One drawable instance — the object itself or one of its clones. */
export class Entity {
  readonly target: Target;
  readonly id: string;
  readonly isClone: boolean;
  readonly type: 'sprite' | 'textBox';

  x = 0;
  y = 0;
  regX = 0;
  regY = 0;
  scaleX = 1;
  scaleY = 1;
  rotation = 0;
  direction = 90;
  width = 0;
  height = 0;
  visible = true;
  flip = false;
  scaleOriginX = 1;
  scaleOriginY = 1;
  collision: number = COLLISION.NONE;

  picture: Picture | null = null;
  effect: Effects = initialEffects();

  /** Text box state. */
  text = '';
  colour = '#000000';
  bgColor = 'transparent';
  fontSize = 20;
  fontFamily = 'Nanum Gothic';
  fontBold = false;
  fontItalic = false;
  underLine = false;
  strike = false;
  textAlign = 0;
  lineBreak = false;

  /** `set_tts_property` keeps the reading voice per entity, as entry does. */
  voice: VoiceProps = { speaker: 'kyuri', speed: 0, pitch: 0, volume: 1 };

  brush: BrushState | null = null;
  paint: BrushState | null = null;
  stamps: StampState[] = [];
  dialog: DialogState | null = null;
  /**
   * Per-clone copies of the object's local variables, indexed the same way as
   * the project's variable list. Only clones carry these.
   */
  localVars: Array<Variable | undefined> | null = null;

  /** Bumped whenever anything that moves pixels changes, to key collision caches. */
  version = 1;
  /** Set when the renderer still has to catch up with this entity. */
  dirty = true;
  removed = false;

  constructor(target: Target, isClone: boolean) {
    this.target = target;
    this.id = isClone ? `${target.id}#${++entitySeq}` : target.id;
    this.isClone = isClone;
    this.type = target.objectType;
  }

  touch(): void {
    this.version++;
    this.dirty = true;
  }

  setX(x: number): void {
    if (typeof x !== 'number') {
      return;
    }
    this.x = x;
    this.touch();
  }

  setY(y: number): void {
    if (typeof y !== 'number') {
      return;
    }
    this.y = y;
    this.touch();
  }

  getX(): number {
    return this.x;
  }

  getY(): number {
    return this.y;
  }

  getDirection(): number {
    return this.direction;
  }

  /** `vertical` rotation mirrors the sprite as the heading crosses the vertical axis. */
  setDirection(dir = 0, flippable = false): void {
    const direction = mod(dir, 360);
    if (this.target.rotateMethod === 'vertical' && !flippable) {
      const previousIsRight = this.direction >= 0 && this.direction < 180;
      const afterIsRight = direction >= 0 && direction < 180;
      if (previousIsRight !== afterIsRight) {
        this.setScaleX(-this.getScaleX());
        this.flip = !this.flip;
      }
    }
    this.direction = direction;
    this.touch();
  }

  setRotation(rotation: number): void {
    this.rotation = mod(this.target.rotateMethod === 'free' ? rotation : 0, 360);
    this.touch();
  }

  getRotation(): number {
    return this.rotation;
  }

  setRegX(regX: number): void {
    this.regX = this.type === 'textBox' ? 0 : regX;
    this.touch();
  }

  setRegY(regY: number): void {
    this.regY = this.type === 'textBox' ? 0 : regY;
    this.touch();
  }

  setScaleX(scaleX: number): void {
    this.scaleX = scaleX;
    if (this.target.project.stopped) {
      this.scaleOriginX = scaleX;
    }
    this.touch();
  }

  setScaleY(scaleY: number): void {
    this.scaleY = scaleY;
    if (this.target.project.stopped) {
      this.scaleOriginY = scaleY;
    }
    this.touch();
  }

  getScaleX(): number {
    return this.scaleX;
  }

  getScaleY(): number {
    return this.scaleY;
  }

  /** Entry's one-number size: the mean of the two transformed side lengths. */
  getSize(): number {
    return (this.width * Math.abs(this.scaleX) + this.height * Math.abs(this.scaleY)) / 2;
  }

  setSize(size: number): void {
    const scale = Math.max(1, size) / this.getSize();
    this.setScaleX(this.scaleX * scale);
    this.setScaleY(this.scaleY * scale);
  }

  setXSize(size: number): void {
    this.setScaleX(this.scaleX * (Math.max(1, size) / this.getSize()));
  }

  setYSize(size: number): void {
    this.setScaleY(this.scaleY * (Math.max(1, size) / this.getSize()));
  }

  resetSize(): void {
    this.setScaleX(this.scaleOriginX);
    this.setScaleY(this.scaleOriginY);
  }

  setWidth(width: number): void {
    this.width = width;
    this.touch();
  }

  setHeight(height: number): void {
    this.height = height;
    this.touch();
  }

  getWidth(): number {
    return this.width;
  }

  getHeight(): number {
    return this.height;
  }

  setVisible(visible: boolean): boolean {
    this.visible = visible;
    this.touch();
    return visible;
  }

  getVisible(): boolean {
    return this.visible;
  }

  getText(): string {
    return this.text;
  }

  setText(text: string): void {
    this.text = text;
    this.measure(false);
    this.touch();
  }

  /**
   * `Entry.EntityObject.updateTextbox` — a text box that does not wrap keeps
   * its width in step with the text it holds, and other blocks read that
   * (size, collision). Entry measures inside `setText`, so this has to be immediate
   * rather than something the renderer fixes up next frame.
   *
   * The height is not part of that: `updateTextbox` only calls `setWidth`, so a
   * box keeps the height it was saved with however much text is written into it.
   * Only a font change re-measures both (`syncFont`), and `withHeight` says so.
   */
  measure(withHeight = true): void {
    if (this.type !== 'textBox' || this.lineBreak) {
      return;
    }
    const size = this.target.project.measureTextBox?.(this);
    if (size) {
      this.width = size.width;
      if (withHeight) {
        this.height = size.height;
      }
    }
  }

  /** `setImage` keeps the registration point where it sat relative to the middle. */
  setImage(picture: Picture | null | undefined): void {
    if (!picture) {
      return;
    }
    const absoluteRegX = this.regX - this.width / 2;
    const absoluteRegY = this.regY - this.height / 2;
    this.picture = picture;
    this.width = picture.dimension.width;
    this.height = picture.dimension.height;
    this.setRegX(this.width / 2 + absoluteRegX);
    this.setRegY(this.height / 2 + absoluteRegY);
    this.touch();
  }

  resetFilter(): void {
    if (this.type !== 'sprite') {
      return;
    }
    this.effect = initialEffects();
    this.touch();
  }

  applyEffects(): void {
    this.effect.alpha = clamp(this.effect.alpha, 0, 1);
    this.touch();
  }

  /** The 2×3 world matrix that maps texture pixels to the collision space. */
  worldMatrix(out: Float64Array): Float64Array {
    const rad = (this.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const sx = this.scaleX * stage.scale;
    const sy = this.scaleY * stage.scale;
    const a = cos * sx;
    const b = sin * sx;
    const c = -sin * sy;
    const d = cos * sy;
    out[0] = a;
    out[1] = b;
    out[2] = c;
    out[3] = d;
    out[4] = this.x * stage.scale + stage.worldWidth / 2 - (a * this.regX + c * this.regY);
    out[5] = -this.y * stage.scale + stage.worldHeight / 2 - (b * this.regX + d * this.regY);
    return out;
  }

  removeClone(): void {
    if (!this.isClone || this.removed) {
      return;
    }
    this.removed = true;
    this.target.removeClone(this);
  }
}

export interface StampState {
  picture: Picture | null;
  x: number;
  y: number;
  regX: number;
  regY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  alpha: number;
}

/** One object in the project — its assets, its scripts, and every live entity of it. */
export class Target {
  readonly project: Project;
  readonly id: string;
  readonly name: string;
  readonly objectType: 'sprite' | 'textBox';
  readonly sceneId: string;
  rotateMethod: string;
  pictures: Picture[] = [];
  sounds: Sound[] = [];
  /** `selectedPicture` — what `getPicture()` with no argument answers. */
  defaultPicture: Picture | null = null;
  entity!: Entity;
  clones: Entity[] = [];
  /** Scripts compiled for this object; index matches `project.scripts`. */
  scripts: CompiledScript[] = [];
  /** Live threads, in the order entry would tick them. */
  threads: Thread[] = [];
  /** Draw order inside the scene; lower is further back. */
  index = 0;

  constructor(project: Project, id: string, name: string, objectType: 'sprite' | 'textBox', sceneId: string, rotateMethod: string) {
    this.project = project;
    this.id = id;
    this.name = name;
    this.objectType = objectType;
    this.sceneId = sceneId;
    this.rotateMethod = rotateMethod;
  }

  /**
   * `Entry.EntryObject.getPicture` — id, then name, then a **1-based index**.
   * Nothing matching is `null`, not the first costume: `모양을 2로 바꾸기` is
   * common, and falling back to the first one silently shows the wrong image.
   */
  getPicture(value: unknown): Picture | null {
    return lookup(this.pictures, value) ?? (value ? null : this.defaultPicture ?? this.pictures[0] ?? null);
  }

  /** Index of a costume the way `getPictureIndex` reports it (-1 when absent). */
  private pictureIndex(value: unknown): number {
    const picture = lookup(this.pictures, value);
    return picture ? this.pictures.indexOf(picture) : -1;
  }

  getNextPicture(value: unknown): Picture | null {
    const length = this.pictures.length;
    const index = this.pictureIndex(value);
    return this.pictures[index === length - 1 ? 0 : index + 1] ?? null;
  }

  getPrevPicture(value: unknown): Picture | null {
    const index = this.pictureIndex(value);
    return this.pictures[index === 0 ? this.pictures.length - 1 : index - 1] ?? null;
  }

  getSound(value: unknown): Sound | null {
    return lookup(this.sounds, value) ?? (value ? null : this.sounds[0] ?? null);
  }

  addClone(source: Entity): Entity {
    const clone = new Entity(this, true);
    clone.x = source.x;
    clone.y = source.y;
    clone.regX = source.regX;
    clone.regY = source.regY;
    clone.scaleX = source.scaleX;
    clone.scaleY = source.scaleY;
    clone.scaleOriginX = source.scaleOriginX;
    clone.scaleOriginY = source.scaleOriginY;
    clone.rotation = source.rotation;
    clone.direction = source.direction;
    clone.width = source.width;
    clone.height = source.height;
    clone.visible = source.visible;
    clone.picture = source.picture;
    clone.effect = { ...source.effect };
    clone.text = source.text;
    clone.colour = source.colour;
    clone.bgColor = source.bgColor;
    clone.fontSize = source.fontSize;
    clone.fontFamily = source.fontFamily;
    clone.fontBold = source.fontBold;
    clone.fontItalic = source.fontItalic;
    clone.underLine = source.underLine;
    clone.strike = source.strike;
    clone.textAlign = source.textAlign;
    clone.lineBreak = source.lineBreak;
    this.clones.push(clone);
    // The renderer slots a clone right under the entity it came from, so it
    // needs to know which one that was.
    this.project.renderer?.addEntity(clone, source);
    return clone;
  }

  removeClone(clone: Entity): void {
    const index = this.clones.indexOf(clone);
    if (index >= 0) {
      this.clones.splice(index, 1);
    }
    this.project.stopThreadsOf(clone);
    this.project.renderer?.removeEntity(clone);
  }

  getClonedEntities(): Entity[] {
    return this.clones.slice();
  }

  /** The object's own entity first, then its clones — the order entry scans in. */
  forEachEntity(visit: (entity: Entity) => void): void {
    visit(this.entity);
    const clones = this.clones;
    for (let i = 0; i < clones.length; i += 1) {
      visit(clones[i]!);
    }
  }
}

export type VariableKind = 'variable' | 'list' | 'slide' | 'timer' | 'answer';

/**
 * One write a block made to a shared or real-time variable, as entry sends it:
 * `index` counts from 0.
 */
export type StoreChange =
  | { type: 'set'; value: string | number }
  | { type: 'append'; data: string | number }
  | { type: 'insert'; index: number; data: string | number }
  | { type: 'delete'; index: number }
  | { type: 'replace'; index: number; data: string | number };

export class Variable {
  readonly id: string;
  readonly name: string;
  readonly objectId: string | null;
  readonly kind: VariableKind;
  readonly isList: boolean;
  readonly isSlide: boolean;
  /**
   * `isCloud`/`isRealTime` on the work's own variable — entry keeps these on
   * its server, so their value outlives a run instead of going back to what the
   * work was saved with.
   */
  isCloud = false;
  isRealTime = false;
  value: string | number = 0;
  /** Items of a list that is not packed. */
  private records: Array<{ data: string | number }> = [];
  /**
   * Items as bare values, set by `pack` on fast-path works. `array` then reads
   * as a copy and writes as a replacement.
   */
  values: Array<string | number> | null = null;
  /**
   * Counts writes, not changes. The wasm kernel keeps its own copy of the
   * numbers it works on and only reads this one back when the count moved, so
   * every place that writes a variable has to say so — `setValue` does it
   * itself, and whatever reaches into `array` calls `touch`.
   */
  revision = 0;
  visible = false;
  x = 0;
  y = 0;
  width = 100;
  height = 120;
  minValue = 0;
  maxValue = 100;
  /**
   * Called after every write. Only the runner's own names (`extras.ts`) set
   * this, and they want each write, not each change: a work writing the same
   * text to `$CLIPBOARD` twice means to copy it twice.
   */
  onWrite: (() => void) | null = null;
  /** Set while the graphics card holds newer items than this list; brings them back. */
  sync: (() => void) | null = null;
  /** Set on stored variables when the store takes single changes (`VariableStore.change`). */
  onStoreChange: ((change: StoreChange) => void) | null = null;
  /** Snapshot taken when the project starts, restored on stop. */
  private snapshotValue: string | number = 0;
  private snapshotArray: Array<{ data: string | number }> = [];
  private snapshotVisible = false;

  constructor(id: string, name: string, objectId: string | null, kind: VariableKind) {
    this.id = id;
    this.name = name;
    this.objectId = objectId;
    this.kind = kind;
    this.isList = kind === 'list';
    this.isSlide = kind === 'slide';
  }

  getValue(): string | number {
    return this.value;
  }

  setValue(value: string | number): void {
    this.revision += 1;
    if (this.isSlide) {
      const n = num(value);
      this.value = clamp(n, this.minValue, this.maxValue);
      this.onWrite?.();
      return;
    }
    this.value = value;
    this.onWrite?.();
  }

  /** Writes a value that the next run also starts from, as entry's snapshot at run start would keep it. */
  setStartValue(value: string | number): void {
    this.setValue(value);
    this.snapshotValue = this.value;
  }

  /** Replaces the items, and the items the next run starts from. */
  setStartArray(items: Array<string | number>): void {
    this.array = items.map((data) => ({ data }));
    this.snapshotArray = items.map((data) => ({ data }));
    this.touch();
  }

  /** Says the list behind `array` was written to. */
  touch(): void {
    this.revision += 1;
  }

  /** `Entry.Variable.isNumber` — decides whether `change_variable` adds or joins. */
  isNumber(): boolean {
    return !isNaN(Number(this.value)) && String(this.value).trim() !== '';
  }

  getArray(): Array<{ data: string | number }> {
    return this.array;
  }

  /**
   * The items as records. Kept on the class rather than defined per object, so
   * a packed list keeps V8's fast property layout.
   */
  get array(): Array<{ data: string | number }> {
    this.sync?.();
    return this.values === null ? this.records : this.values.map((data) => ({ data }));
  }

  set array(items: Array<{ data: string | number }>) {
    this.sync?.();
    if (this.values === null) {
      this.records = items;
    } else {
      this.values = items.map((item) => item.data);
    }
  }

  /** Stores the list's items as bare values in `values` (fast paths only). */
  pack(): void {
    if (!this.isList || this.values) {
      return;
    }
    this.values = this.records.map((item) => item.data);
    this.records = [];
  }

  /** Item count, however the items are stored. */
  get size(): number {
    return this.values ? this.values.length : this.array.length;
  }

  /** The item at a 0-based position, however the items are stored. */
  item(at: number): string | number | undefined {
    return this.values ? this.values[at] : this.array[at]?.data;
  }

  /** Whether the value is stored outside the run rather than reset with it. */
  get isStored(): boolean {
    return this.isCloud || this.isRealTime;
  }

  takeSnapshot(): void {
    this.snapshotValue = this.value;
    this.snapshotArray = this.array.map((item) => ({ data: item.data }));
    this.snapshotVisible = this.visible;
  }

  loadSnapshot(): void {
    // A stored variable keeps what it holds; only where it sits goes back.
    if (!this.isStored) {
      this.value = this.snapshotValue;
      this.array = this.snapshotArray.map((item) => ({ data: item.data }));
      this.revision += 1;
    }
    this.visible = this.snapshotVisible;
  }
}

export interface CompiledScript {
  /** Event that starts it: `start`, `when_message_cast`, … */
  event: string;
  /** Message id, key code, or whatever the hat block filters on. */
  filter: string | null;
  /** Generator body produced by the compiler. */
  body: ScriptBody;
  /** Block id of the hat, for error reporting. */
  blockId: string;
}

/**
 * What compiled code yields: a number ends the frame, a generator is a function
 * call the thread runs first and whose result it sends back.
 */
export type Yielded = number | CallFrame;

/** One function call in progress on a thread's call stack. */
export type CallFrame = Generator<Yielded, unknown, unknown>;

export type ScriptBody = (entity: Entity, thread: Thread) => Generator<Yielded, void, unknown>;

/** One compiled `함수 정의하기`, as the generated module's `F` array holds it. */
export type CompiledFunction = (entity: Entity, thread: Thread, args: unknown[]) => CallFrame;

/** A function compiled as plain javascript: it runs to its end in one call. */
export type DirectFunction = (entity: Entity, thread: Thread, args: unknown[]) => unknown;

/** One running script — entry's `Entry.Executor`. */
export class Thread {
  readonly target: Target;
  readonly entity: Entity;
  readonly script: CompiledScript;
  iterator: Generator<Yielded, void, unknown>;
  /** The body and the calls nested in it, innermost last. Kept off the JS stack. */
  private frames: CallFrame[];
  done = false;
  /** True while this thread's generator is on the stack. */
  running = false;
  /** Scratch space the compiled body keeps between frames. */
  state: Record<string, unknown> = {};
  /** How many function calls are nested right now — the compiler's recursion guard. */
  depth = 0;

  constructor(target: Target, entity: Entity, script: CompiledScript) {
    this.target = target;
    this.entity = entity;
    this.script = script;
    this.iterator = script.body(entity, this);
    this.frames = [this.iterator as CallFrame];
  }

  step(): void {
    if (this.done || this.running) {
      return;
    }
    this.running = true;
    try {
      this.resume();
    } finally {
      this.running = false;
    }
  }

  /** Runs the innermost frame until one yields a number or the body ends. */
  private resume(): void {
    const frames = this.frames;
    let input: unknown;
    let thrown = false;
    let error: unknown;
    for (;;) {
      const frame = frames[frames.length - 1]!;
      let result: IteratorResult<Yielded, unknown>;
      try {
        result = thrown ? frame.throw(error) : frame.next(input);
        thrown = false;
      } catch (caught) {
        frames.pop();
        if (!frames.length) {
          this.done = true;
          throw caught;
        }
        thrown = true;
        error = caught;
        continue;
      }
      if (result.done) {
        frames.pop();
        if (!frames.length) {
          this.done = true;
          return;
        }
        input = result.value;
        continue;
      }
      const value = result.value;
      if (typeof value === 'number') {
        return;
      }
      frames.push(value);
      input = undefined;
    }
  }

  /**
   * A thread can be told to stop from inside its own body (`stop_object`,
   * scene changes), and a generator cannot be closed while it is running —
   * marking it done is enough, the frame it is in returns on its own.
   */
  stop(): void {
    this.done = true;
    if (!this.running) {
      for (let at = this.frames.length - 1; at >= 0; at -= 1) {
        this.frames[at]!.return(undefined);
      }
      this.frames.length = 0;
    }
  }
}

export interface RendererLike {
  addEntity(entity: Entity, source?: Entity): void;
  removeEntity(entity: Entity): void;
  flush(): void;
}

export interface Scene {
  id: string;
  name: string;
}

/** Everything the running project holds. Declared here so `Target` can reach back. */
export interface Project {
  scenes: Scene[];
  targets: Target[];
  renderer: RendererLike | null;
  stopped: boolean;
  stopThreadsOf(entity: Entity): void;
  /** Measured size of a text box's current text, when a measurer is attached. */
  measureTextBox?(entity: Entity): { width: number; height: number } | null;
}
