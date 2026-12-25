/**
 * @fileoverview Block operations called by compiled code, one per Entry block, ported from entryjs
 * `src/playground/blocks/block_*.js`. Blocks that span frames are generators used with `yield*`.
 */
import { BOUNCE_THRESHOLD, TOUCH_THRESHOLD } from '../collision/detect.ts';
import * as cast from './cast.ts';
import {
  COLLISION,
  stage,
  strokeWidth,
  type BrushState,
  type Entity,
  type Stroke,
  type Target,
  type Variable,
} from './model.ts';
import { cellToRowCol, columnIndex } from './table.ts';
import { GUEST, maskedUserId } from './engine.ts';
import type { Vm } from './engine.ts';
import { koreaAreaCode } from './expansion.ts';

export type Ops = ReturnType<typeof createOps>;

/**
 * Thrown to unwind a script that was told to stop from inside itself. Entry
 * ends the executor and its `execute` loop bails out at the very next check,
 * so nothing after the stopping block runs — including the rest of a function
 * the block was called from.
 */
export class ThreadStop extends Error {
  constructor() {
    super('thread stopped');
    this.name = 'ThreadStop';
  }
}

const SQRT3 = Math.sqrt(3);
const HALF_SQRT2 = Math.SQRT2 / 2;

/** `Entry.preciseTrig` — exact values on the angles people actually type. */
const TRIG: Record<string, Record<number, number>> = {
  sin: {
    0: 0, 30: 0.5, 45: HALF_SQRT2, 60: SQRT3 / 2, 90: 1, 120: SQRT3 / 2, 135: HALF_SQRT2,
    150: 0.5, 180: 0, 210: -0.5, 225: -HALF_SQRT2, 240: -SQRT3 / 2, 270: -1,
    300: -SQRT3 / 2, 315: -HALF_SQRT2, 330: -0.5, 360: 0,
  },
  cos: {
    0: 1, 30: SQRT3 / 2, 45: HALF_SQRT2, 60: 0.5, 90: 0, 120: -0.5, 135: -HALF_SQRT2,
    150: -SQRT3 / 2, 180: -1, 210: -SQRT3 / 2, 225: -HALF_SQRT2, 240: -0.5, 270: 0,
    300: 0.5, 315: HALF_SQRT2, 330: SQRT3 / 2, 360: 1,
  },
  tan: {
    0: 0, 30: SQRT3 / 3, 45: 1, 60: SQRT3, 90: Infinity, 120: -SQRT3, 135: -1,
    150: -SQRT3 / 3, 180: 0, 210: SQRT3 / 3, 225: 1, 240: SQRT3, 270: -Infinity,
    300: -SQRT3, 315: -1, 330: -SQRT3 / 3, 360: 0,
  },
};

function preciseTrig(degrees: number, operator: 'sin' | 'cos' | 'tan'): number {
  const angle = degrees % 360;
  const table = TRIG[operator]!;
  if (Object.prototype.hasOwnProperty.call(table, angle)) {
    return table[angle]!;
  }
  return Math[operator]((angle * Math.PI) / 180);
}

/** Values that let the translate blocks answer like Entry (`Lang.Blocks`, `checkText`). */
const TRANSLATE_MAX_CHARS = 3000;
const NO_SENTENCE = '문장이 없습니다';
const SENTENCE_TOO_LONG = '3000자까지만 입력할 수 있습니다.';
const UNKNOWN_SENTENCE = '알 수 없는 문장입니다.';

/** Language names `언어 감지` answers with, as Entry displays them (`Lang.Blocks.vietnamese` is `베트남`). */
const LANGUAGE_NAMES: Record<string, string> = {
  ko: '한국어', en: '영어', ja: '일본어', 'zh-CN': '중국어간체', 'zh-TW': '중국어번체',
  es: '스페인어', fr: '프랑스어', de: '독일어', ru: '러시아어', pt: '포르투갈어',
  th: '태국어', vi: '베트남', id: '인도네시아어', hi: '힌디어',
};

/**
 * A language as papago names it. Works written by hand (or by an older editor)
 * may give the name people read (`한국어`, `중국어 간체`); those become the code.
 */
function languageCode(value: string): string {
  const name = value.replace(/\s+/g, '');
  if (name === '베트남어') return 'vi';
  for (const [code, label] of Object.entries(LANGUAGE_NAMES)) {
    if (label === name) return code;
  }
  return value;
}

/**
 * Holds the script across frames until `answer` settles, the way entry's async
 * blocks hold theirs. A refused answer reads as the fallback.
 */
/** Waits on a promise frame by frame; a rejection is thrown into the script. */
function* awaitPromise<T>(promise: Promise<T>): Generator<number, T> {
  let done = false;
  let value: T | undefined;
  let failure: unknown = null;
  void promise.then(
    (result) => { value = result; done = true; },
    (error) => { failure = error ?? new Error('failed'); done = true; },
  );
  while (!done) {
    yield 0;
  }
  if (failure) {
    throw failure;
  }
  return value as T;
}

/** `speech_to_text_convert` records for at most a minute. */
const STT_LIMIT_MS = 60_000;
/** The speech box's label suffix per recognition language. */
const STT_LANGUAGES: Record<string, string> = { Kor: '한국어', Eng: '영어', Jpn: '일본어' };

function* settle(answer: Promise<string>, fallback: string): Generator<number, string> {
  let value: string | null = null;
  let done = false;
  void answer.then(
    (result) => { value = result; done = true; },
    () => { done = true; },
  );
  while (!done) {
    yield 0;
  }
  return value || fallback;
}

function factorial(n: number): number {
  let result = 1;
  for (let i = 2; i <= n; i += 1) {
    result *= i;
  }
  return result;
}

/** `Entry.convertToRoundedDecimals` — dialogs round long decimals before showing. */
function roundedDecimals(value: unknown, decimals: number): unknown {
  if (!cast.isNumber(value) || !/\d+\.\d+$/.test(String(value))) {
    return value;
  }
  return Number(`${Math.round(Number(`${value}e${decimals}`))}e-${decimals}`);
}

/** Counts pens as they are made, which is the order their layers stack in. */
let penOrder = 0;

function newBrush(): BrushState {
  penOrder += 1;
  return {
    color: '#ff0000',
    thickness: 1,
    opacity: 0,
    stop: false,
    started: penOrder,
    path: [] as number[],
    strokes: [] as Stroke[],
    fill: false,
  };
}

/** `Entry.setBasicBrush` / `setBasicPaint` — made idle so it draws nothing yet. */
function ensureBrush(entity: Entity, which: 'brush' | 'paint'): BrushState {
  let state = entity[which];
  if (!state) {
    state = newBrush();
    state.stop = true;
    entity[which] = state;
  }
  return state;
}

export function createOps(vm: Vm) {
  /** Extends the pen trail after the entity moved. */
  function pen(entity: Entity): void {
    const brush = entity.brush;
    if (brush && !brush.stop) {
      brush.path.push(entity.x, entity.y);
      vm.renderer?.penChanged?.(entity);
    }
    const paint = entity.paint;
    if (paint && !paint.stop) {
      paint.path.push(entity.x, entity.y);
      vm.renderer?.penChanged?.(entity);
    }
  }

  function targetFor(id: string): Target | null {
    return vm.targetOf(id);
  }

  function entityFor(id: string): Entity | null {
    return vm.entityOf(id);
  }

  function variable(entity: Entity, index: number): Variable | null {
    return vm.variableAt(index, entity);
  }

  /**
   * `Entry.getListRealIndex`. The three keywords are the only indices that are
   * not a number and none of them parses as one, so naming them is the same
   * test as asking whether the index is numeric first.
   */
  function listIndex(raw: unknown, list: Variable): number {
    if (typeof raw === 'string') {
      if (raw === 'FIRST') {
        return 1;
      }
      if (raw === 'LAST') {
        return list.array.length;
      }
      if (raw === 'RANDOM') {
        return Math.floor(Math.random() * list.array.length) + 1;
      }
    }
    return Number(raw);
  }

  function startStroke(entity: Entity, which: 'brush' | 'paint'): void {
    const state = entity[which];
    if (!state) {
      return;
    }
    if (state.path.length >= 4) {
      state.strokes.push({
        color: state.color,
        thickness: strokeWidth(state),
        opacity: state.opacity,
        points: state.path,
        fill: which === 'paint',
      });
    }
    state.path = [entity.x, entity.y];
    vm.renderer?.penChanged?.(entity);
  }

  const ops = {
    // -----------------------------------------------------------------------
    //  Moving
    // -----------------------------------------------------------------------
    moveDirection(entity: Entity, value: number): void {
      const radians = ((entity.rotation + entity.direction - 90) / 180) * Math.PI;
      entity.setX(entity.x + value * Math.cos(radians));
      entity.setY(entity.y - value * Math.sin(radians));
      pen(entity);
    },

    moveX(entity: Entity, value: number): void {
      entity.setX(entity.x + value);
      pen(entity);
    },

    moveY(entity: Entity, value: number): void {
      entity.setY(entity.y + value);
      pen(entity);
    },

    moveToAngle(entity: Entity, value: number, angle: number): void {
      entity.setX(entity.x + value * Math.cos(((angle - 90) / 180) * Math.PI));
      entity.setY(entity.y - value * Math.sin(((angle - 90) / 180) * Math.PI));
      pen(entity);
    },

    locateX(entity: Entity, value: number): void {
      entity.setX(value);
      pen(entity);
    },

    locateY(entity: Entity, value: number): void {
      entity.setY(value);
      pen(entity);
    },

    locateXY(entity: Entity, x: number, y: number): void {
      entity.setX(x);
      entity.setY(y);
      pen(entity);
    },

    locateTo(entity: Entity, targetId: string): void {
      const point = ops.pointOf(targetId);
      if (!point) {
        return;
      }
      entity.setX(Number(point.x));
      entity.setY(Number(point.y));
      pen(entity);
    },

    pointOf(targetId: string): { x: number; y: number } | null {
      if (targetId === 'mouse') {
        return { x: vm.mouseX, y: vm.mouseY };
      }
      const target = entityFor(targetId);
      return target ? { x: target.x, y: target.y } : null;
    },

    *moveXYTime(entity: Entity, seconds: number, dx: number, dy: number) {
      let frames = Math.max(Math.floor(seconds * vm.frameRate), 1);
      const stepX = dx / frames;
      const stepY = dy / frames;
      const step = () => {
        entity.setX(entity.x + stepX);
        entity.setY(entity.y + stepY);
        frames -= 1;
        pen(entity);
      };
      if (frames === 1) {
        step();
      }
      while (frames !== 0) {
        step();
        yield 0;
      }
    },

    *locateXYTime(entity: Entity, seconds: number, x: number, y: number) {
      let frames = Math.max(Math.floor(seconds * vm.frameRate), 1);
      const step = () => {
        entity.setX(entity.x + (x - entity.x) / frames);
        entity.setY(entity.y + (y - entity.y) / frames);
        frames -= 1;
        pen(entity);
      };
      if (frames === 1) {
        step();
      }
      while (frames !== 0) {
        step();
        yield 0;
      }
    },

    *locateObjectTime(entity: Entity, seconds: number, targetId: string) {
      const frames = Math.floor(seconds * vm.frameRate);
      const point = ops.pointOf(targetId);
      if (!point) {
        return;
      }
      if (frames === 0) {
        entity.setX(Number(point.x));
        entity.setY(Number(point.y));
        pen(entity);
        return;
      }
      const stepX = (point.x - entity.x) / frames;
      const stepY = (point.y - entity.y) / frames;
      let left = frames;
      while (left !== 0) {
        entity.setX(entity.x + stepX);
        entity.setY(entity.y + stepY);
        left -= 1;
        pen(entity);
        yield 0;
      }
    },

    rotateRelative(entity: Entity, value: number): void {
      entity.setRotation(value + entity.rotation);
    },

    directionRelative(entity: Entity, value: number): void {
      entity.setDirection(value + entity.direction);
    },

    rotateAbsolute(entity: Entity, value: number): void {
      entity.setRotation(value);
    },

    directionAbsolute(entity: Entity, value: number): void {
      entity.setDirection(value);
    },

    *rotateByTime(entity: Entity, seconds: number, angle: number) {
      let frames = Math.max(Math.floor(seconds * vm.frameRate), 1);
      const stepAngle = angle / frames;
      const step = () => {
        entity.setRotation(entity.rotation + stepAngle);
        frames -= 1;
      };
      if (frames === 1) {
        step();
      }
      while (frames !== 0) {
        step();
        yield 0;
      }
    },

    *directionByTime(entity: Entity, seconds: number, angle: number) {
      let frames = Math.max(Math.floor(seconds * vm.frameRate), 1);
      const stepAngle = angle / frames;
      const step = () => {
        entity.setDirection(entity.direction + stepAngle);
        frames -= 1;
      };
      if (frames === 1) {
        step();
      }
      while (frames !== 0) {
        step();
        yield 0;
      }
    },

    seeAngleObject(entity: Entity, targetId: string): void {
      if (entity.target.id === targetId) {
        return;
      }
      const point = ops.pointOf(targetId);
      if (!point) {
        return;
      }
      const deltaX = point.x - entity.x;
      const deltaY = point.y - entity.y;
      let value: number;
      if (deltaX === 0 && deltaY === 0) {
        value = entity.direction + entity.rotation;
      } else if (deltaX >= 0) {
        value = (-Math.atan(deltaY / deltaX) / Math.PI) * 180 + 90;
      } else {
        value = (-Math.atan(deltaY / deltaX) / Math.PI) * 180 + 270;
      }
      if (entity.target.rotateMethod === 'free') {
        const native = entity.direction + entity.rotation;
        entity.setRotation(entity.rotation + value - native);
      } else {
        entity.setDirection(value);
      }
    },

    /** `bounce_wall` — flips the heading once per contact, per entry's state machine. */
    bounceWall(entity: Entity): void {
      const method = entity.target.rotateMethod;
      const angle =
        method === 'free' ? cast.mod(entity.rotation + entity.direction, 360) : entity.direction;
      const flipVertical = () => {
        if (method === 'free') {
          entity.setRotation(-entity.rotation - entity.direction * 2 + 180);
        } else {
          entity.setDirection(-entity.direction + 180);
        }
      };
      const flipHorizontal = () => {
        if (method === 'free') {
          entity.setRotation(-entity.rotation - entity.direction * 2);
        } else {
          entity.setDirection(-entity.direction + 360);
        }
      };
      const hits = (side: string) => vm.collision.touchingWall(entity, side, BOUNCE_THRESHOLD);

      const test = (first: string, second: string, firstFlag: number, secondFlag: number, flip: () => void) => {
        let skip = entity.collision === firstFlag;
        let hit = hits(first);
        if (!hit && skip) {
          entity.collision = COLLISION.NONE;
        }
        if (hit && skip) {
          hit = false;
        }
        if (hit) {
          flip();
          entity.collision = firstFlag;
          return;
        }
        skip = entity.collision === secondFlag;
        let other = hits(second);
        if (!other && skip) {
          entity.collision = COLLISION.NONE;
        }
        if (other && skip) {
          other = false;
        }
        if (other) {
          flip();
          entity.collision = secondFlag;
        }
      };

      if ((angle < 90 && angle >= 0) || (angle < 360 && angle >= 270)) {
        test('wall_up', 'wall_down', COLLISION.UP, COLLISION.DOWN, flipVertical);
      } else if (angle < 270 && angle >= 90) {
        test('wall_down', 'wall_up', COLLISION.DOWN, COLLISION.UP, flipVertical);
      }
      if (angle < 360 && angle >= 180) {
        test('wall_left', 'wall_right', COLLISION.LEFT, COLLISION.RIGHT, flipHorizontal);
      } else if (angle < 180 && angle >= 0) {
        test('wall_right', 'wall_left', COLLISION.RIGHT, COLLISION.LEFT, flipHorizontal);
      }
    },

    // -----------------------------------------------------------------------
    //  Looks
    // -----------------------------------------------------------------------
    dialog(entity: Entity, message: unknown, mode: string): void {
      entity.dialog = { message: dialogText(message), mode: mode as 'speak' | 'think' };
      entity.dirty = true;
      vm.renderer?.syncDialog?.(entity);
    },

    *dialogTime(entity: Entity, message: unknown, seconds: number, mode: string) {
      ops.dialog(entity, message, mode);
      const until = vm.clock + seconds * 1000;
      while (vm.clock < until && entity.dialog) {
        yield 0;
      }
      ops.removeDialog(entity);
    },

    removeDialog(entity: Entity): void {
      entity.dialog = null;
      entity.dirty = true;
      vm.renderer?.syncDialog?.(entity);
    },

    setPicture(entity: Entity, id: string): void {
      entity.setImage(entity.target.getPicture(id));
    },

    nextPicture(entity: Entity, direction: string): void {
      const current = entity.picture?.id ?? '';
      const picture =
        direction === 'prev'
          ? entity.target.getPrevPicture(current)
          : entity.target.getNextPicture(current);
      entity.setImage(picture);
    },

    addEffect(entity: Entity, effect: string, value: number): void {
      if (effect === 'color') {
        entity.effect.hsv += value;
      } else if (effect === 'brightness') {
        entity.effect.brightness += value;
      } else if (effect === 'transparency') {
        entity.effect.alpha -= value / 100;
      }
      entity.applyEffects();
    },

    setEffect(entity: Entity, effect: string, value: number): void {
      if (effect === 'color') {
        entity.effect.hsv = value;
      } else if (effect === 'brightness') {
        entity.effect.brightness = value;
      } else if (effect === 'transparency') {
        entity.effect.alpha = 1 - value / 100;
      }
      entity.applyEffects();
    },

    /**
     * `크기를 N% 로 정하기` — the size block of ten years ago. It reads the scale
     * the work was saved with, so 100 is that size however big it is now.
     */
    setScalePercent(entity: Entity, percent: number): void {
      const scale = percent / 100;
      entity.setScaleX(scale * entity.scaleOriginX);
      entity.setScaleY(scale * entity.scaleOriginY);
    },

    /** `크기를 N% 만큼 바꾸기` — multiplies both axes by `(N + 100)%`. */
    changeScalePercent(entity: Entity, percent: number): void {
      const scale = (percent + 100) / 100;
      entity.setScaleX(entity.getScaleX() * scale);
      entity.setScaleY(entity.getScaleY() * scale);
    },

    stretchSize(entity: Entity, dimension: unknown, value: number): void {
      if (dimension === 'WIDTH') {
        entity.setXSize(entity.getSize() + value);
      } else {
        entity.setYSize(entity.getSize() + value);
      }
    },

    changeObjectIndex(entity: Entity, location: string): void {
      vm.renderer?.moveEntity?.(entity, location);
    },

    // -----------------------------------------------------------------------
    //  Flow
    // -----------------------------------------------------------------------
    *waitSecond(seconds: number) {
      const until = vm.clock + (60 / vm.frameRate) * seconds * 1000;
      yield 0;
      while (vm.clock < until) {
        yield 0;
      }
    },

    /**
     * `save` — writes the `store` names out and waits for the write to land.
     * `save async` calls `saveStore` instead and carries straight on.
     */
    *saveStoreWait() {
      let done = false;
      void vm.save.write().then(() => {
        done = true;
      });
      while (!done) {
        yield 0;
      }
    },

    /** `save async` — hands the write over without waiting for it. */
    saveStore(): void {
      void vm.save.write();
    },

    /** Ends the running script here and now; nothing after this call runs. */
    die(): never {
      throw new ThreadStop();
    },

    stopAll(): void {
      for (const target of vm.targets) {
        for (const thread of target.threads) {
          thread.stop();
        }
        target.threads = [];
      }
    },

    stopEntity(entity: Entity): void {
      vm.stopThreadsOf(entity);
    },

    stopTarget(entity: Entity): void {
      const target = entity.target;
      for (const thread of target.threads) {
        thread.stop();
      }
      target.threads = [];
    },

    // Marked, not spliced — see `Vm.stopThreadsOf`.
    stopOtherThreads(entity: Entity, current: unknown): void {
      for (const thread of entity.target.threads) {
        if (thread !== current && thread.entity === entity) {
          thread.stop();
        }
      }
    },

    stopOtherTargets(entity: Entity): void {
      for (const target of vm.targets) {
        if (target === entity.target) {
          continue;
        }
        for (const thread of target.threads) {
          thread.stop();
        }
        target.threads = [];
      }
    },

    restart(): void {
      vm.stop();
      vm.start();
    },

    /**
     * `작품 정지하기`. `Entry.engine.toggleStop` — the stop button, not
     * `stop all`: every script ends and the work goes back to its start screen.
     */
    stopRun(): void {
      vm.stop();
      vm.reset();
    },

    createClone(entity: Entity, targetId: string): void {
      if (targetId === 'self') {
        vm.addClone(entity.target, entity);
        return;
      }
      const target = targetFor(targetId);
      if (target) {
        vm.addClone(target, target.entity);
      }
    },

    removeAllClones(entity: Entity): void {
      for (const clone of entity.target.getClonedEntities()) {
        clone.removeClone();
      }
    },

    // -----------------------------------------------------------------------
    //  Events and scenes
    // -----------------------------------------------------------------------
    castMessage(id: string): void {
      vm.queueMessage(id);
    },

    /** `message_cast_wait` read as a value: raises on the spot and yields Entry's scope, stringified. */
    raiseMessage(id: string): string {
      vm.fireEvent('when_message_cast', id);
      return '[object Object]';
    },

    *castMessageWait(id: string) {
      const started = vm.fireEvent('when_message_cast', id);
      while (started.some((thread) => !thread.done)) {
        yield 0;
      }
    },

    startScene(id: string): void {
      vm.selectScene(id);
      vm.fireEvent('when_scene_start');
    },

    startNeighborScene(operator: string): void {
      const index = vm.scenes.findIndex((scene) => scene.id === vm.currentSceneId);
      const next = operator === 'next' ? index + 1 : index - 1;
      const scene = vm.scenes[next];
      if (scene) {
        vm.selectScene(scene.id);
        vm.fireEvent('when_scene_start');
      }
    },

    entityOf(id: string): Entity | null {
      return entityFor(id);
    },

    // -----------------------------------------------------------------------
    //  Variables and lists
    // -----------------------------------------------------------------------
    getVariable(entity: Entity, index: number): string | number {
      return variable(entity, index)?.getValue() ?? 0;
    },

    setVariable(entity: Entity, index: number, value: unknown): void {
      const target = variable(entity, index);
      if (!target) {
        return;
      }
      target.setValue(value as string | number);
      target.onStoreChange?.({ type: 'set', value: target.value });
    },

    /** Adds when both sides read as numbers, joins as text otherwise. */
    changeVariable(entity: Entity, index: number, value: unknown): void {
      const target = variable(entity, index);
      if (!target) {
        return;
      }
      const current = target.getValue();
      if (cast.isNumber(value) && target.isNumber()) {
        // Entry stores the result of `toFixed`, so a counter holds "1", not 1.
        const places = maxFloatPoint([value as string | number, current]);
        target.setValue(vm.cast.addNum(Number(value), Number(current)).toFixed(places));
      } else {
        target.setValue(`${current}${value}`);
      }
      target.onStoreChange?.({ type: 'set', value: target.value });
    },

    /** `changeVariable` with a plain javascript sum, for `$GPU` functions. */
    addVariable(entity: Entity, index: number, value: unknown): void {
      const target = variable(entity, index);
      if (!target) {
        return;
      }
      const number = cast.isNumber(value) && target.isNumber();
      target.setValue(number ? Number(target.value) + Number(value) : `${target.getValue()}${value}`);
      target.onStoreChange?.({ type: 'set', value: target.value });
    },

    showVariable(entity: Entity, index: number, visible: boolean): void {
      const target = variable(entity, index);
      if (target) {
        target.visible = visible;
      }
    },

    listValue(entity: Entity, index: number, raw: unknown): string | number {
      const list = variable(entity, index);
      if (!list) {
        return 0;
      }
      const at = listIndex(raw, list);
      return list.array[at - 1]?.data ?? 0;
    },

    listLength(entity: Entity, index: number): number {
      return variable(entity, index)?.array.length ?? 0;
    },

    listIncludes(entity: Entity, index: number, data: string): boolean {
      const list = variable(entity, index);
      if (!list) {
        return false;
      }
      for (const item of list.array) {
        if (String(item.data) === data) {
          return true;
        }
      }
      return false;
    },

    listAppend(entity: Entity, index: number, value: unknown): void {
      const list = variable(entity, index);
      if (!list) {
        return;
      }
      list.array.push({ data: value as string | number });
      list.touch();
      list.onStoreChange?.({ type: 'append', data: value as string | number });
    },

    listRemove(entity: Entity, index: number, raw: unknown): void {
      const list = variable(entity, index);
      if (!list) {
        return;
      }
      const at = listIndex(raw, list);
      if (at >= 1 && at <= list.array.length) {
        list.array.splice(at - 1, 1);
        list.touch();
        list.onStoreChange?.({ type: 'delete', index: at - 1 });
      }
    },

    listInsert(entity: Entity, index: number, raw: unknown, value: unknown): void {
      const list = variable(entity, index);
      if (!list) {
        return;
      }
      const at = listIndex(raw, list);
      if (at >= 1 && at <= list.array.length + 1) {
        list.array.splice(at - 1, 0, { data: value as string | number });
        list.touch();
        list.onStoreChange?.({ type: 'insert', index: at - 1, data: value as string | number });
      }
    },

    listReplace(entity: Entity, index: number, raw: unknown, value: unknown): void {
      const list = variable(entity, index);
      if (!list) {
        return;
      }
      const at = listIndex(raw, list);
      if (at >= 1 && at <= list.array.length) {
        list.array[at - 1] = { data: value as string | number };
        list.touch();
        list.onStoreChange?.({ type: 'replace', index: at - 1, data: value as string | number });
      }
    },

    *askAndWait(entity: Entity, message: unknown) {
      ops.dialog(entity, message, 'ask');
      vm.question = String(message);
      vm.pendingAnswer = null;
      vm.renderer?.showQuestion?.(String(message));
      while (vm.pendingAnswer === null) {
        yield 0;
      }
      vm.answer = vm.pendingAnswer;
      vm.pendingAnswer = null;
      vm.question = null;
      vm.renderer?.hideQuestion?.();
      ops.removeDialog(entity);
    },

    answer(): string | number {
      return vm.answer;
    },

    showAnswer(visible: boolean): void {
      vm.answerVisible = visible;
    },

    // -----------------------------------------------------------------------
    //  Text boxes
    // -----------------------------------------------------------------------
    readText(entity: Entity, targetId: string): string {
      const source = targetId === 'self' ? entity : entityFor(targetId);
      return (source?.text ?? '').replace(/\n/gim, ' ');
    },

    /** `EntityObject.applyEffectByNameAndValue` — the field carries entry's own name. */
    textEffect(entity: Entity, effect: string, mode: string): void {
      const on = mode === 'on';
      if (effect === 'fontBold') {
        entity.fontBold = on;
      } else if (effect === 'fontItalic') {
        entity.fontItalic = on;
      } else if (effect === 'underLine') {
        entity.underLine = on;
      } else if (effect === 'strike') {
        entity.strike = on;
      }
      entity.measure();
      entity.touch();
    },

    textFont(entity: Entity, font: string): void {
      entity.fontFamily = font;
      entity.measure();
      entity.touch();
    },

    textColor(entity: Entity, colour: string): void {
      entity.colour = colour.startsWith('#') ? colour : `#${colour}`;
      entity.touch();
    },

    textBgColor(entity: Entity, colour: string): void {
      entity.bgColor = colour.startsWith('#') ? colour : `#${colour}`;
      entity.touch();
    },

    // -----------------------------------------------------------------------
    //  Sound
    // -----------------------------------------------------------------------
    playSound(entity: Entity, id: string, startSeconds = 0, durationSeconds = 0): void {
      const sound = entity.target.getSound(id);
      if (sound) {
        vm.audio?.play(
          sound,
          entity.id,
          startSeconds * 1000,
          durationSeconds ? durationSeconds * 1000 : undefined,
        );
      }
    },

    playSoundRange(entity: Entity, id: string, start: number, end: number): void {
      const sound = entity.target.getSound(id);
      if (!sound) {
        return;
      }
      const from = Math.min(start, end) * 1000;
      const to = Math.max(start, end) * 1000;
      vm.audio?.play(sound, entity.id, from, to - from);
    },

    *playSoundWait(entity: Entity, id: string, startSeconds = 0, durationSeconds = 0) {
      const sound = entity.target.getSound(id);
      if (!sound) {
        return;
      }
      ops.playSound(entity, id, startSeconds, durationSeconds);
      const speed = vm.audio?.getSpeed() ?? 1;
      const ms = durationSeconds
        ? durationSeconds * 1000
        : Math.floor((sound.duration * 1000) / speed);
      const until = vm.clock + ms;
      yield 0;
      while (vm.clock < until) {
        yield 0;
      }
    },

    *playSoundRangeWait(entity: Entity, id: string, start: number, end: number) {
      const sound = entity.target.getSound(id);
      if (!sound) {
        return;
      }
      ops.playSoundRange(entity, id, start, end);
      const ms = Math.abs(end - start) * 1000;
      const until = vm.clock + ms;
      yield 0;
      while (vm.clock < until) {
        yield 0;
      }
    },

    changeVolume(value: number): void {
      vm.audio?.setVolume(cast.clamp((vm.audio?.getVolume() ?? 1) + value / 100, 0, 1));
    },

    setVolume(value: number): void {
      vm.audio?.setVolume(cast.clamp(value / 100, 0, 1));
    },

    volume(): number {
      return (vm.audio?.getVolume() ?? 1) * 100;
    },

    changeSpeed(value: number): void {
      vm.audio?.setSpeed(cast.clamp((vm.audio?.getSpeed() ?? 1) + value, 0.5, 2));
    },

    setSpeed(value: number): void {
      vm.audio?.setSpeed(cast.clamp(value, 0.5, 2));
    },

    speed(): number {
      return vm.audio?.getSpeed() ?? 1;
    },

    stopSounds(entity: Entity, target: string): void {
      if (target === 'thisOnly') {
        vm.audio?.stopEntity(entity.id);
        return;
      }
      if (target === 'other_objects') {
        vm.audio?.stopExcept(entity.id);
      } else {
        vm.audio?.stopAll();
      }
      // `읽어주기` is a sound instance too, and entry files it under `global`
      // rather than under an object, so every target but `thisOnly` reaches it.
      vm.speech?.stop();
    },

    playBgm(entity: Entity, id: string): void {
      const sound = entity.target.getSound(id);
      if (sound) {
        vm.audio?.playBgm(sound);
      }
    },

    stopBgm(): void {
      vm.audio?.stopBgm();
    },

    soundDuration(entity: Entity, id: string): number {
      return entity.target.getSound(id)?.duration ?? 0;
    },

    // -----------------------------------------------------------------------
    //  Pen
    // -----------------------------------------------------------------------
    startDrawing(entity: Entity): void {
      if (entity.brush) {
        entity.brush.stop = false;
      } else {
        entity.brush = newBrush();
      }
      startStroke(entity, 'brush');
    },

    stopDrawing(entity: Entity): void {
      if (entity.brush) {
        entity.brush.stop = true;
        startStroke(entity, 'brush');
        entity.brush.path = [];
      }
    },

    startFill(entity: Entity): void {
      if (entity.paint) {
        entity.paint.stop = false;
      } else {
        entity.paint = newBrush();
      }
      startStroke(entity, 'paint');
    },

    stopFill(entity: Entity): void {
      if (entity.paint) {
        entity.paint.stop = true;
        startStroke(entity, 'paint');
        entity.paint.path = [];
      }
    },

    setPenColor(entity: Entity, colour: string): void {
      const brush = ensureBrush(entity, 'brush');
      startStroke(entity, 'brush');
      // `set_color` keeps `Entry.hex2rgb(colour)`, not the text it was given.
      brush.color = vm.cast.hexColor(colour);
    },

    setRandomPenColor(entity: Entity): void {
      const random = () =>
        cast.rgbToHex(
          Math.floor(Math.random() * 256),
          Math.floor(Math.random() * 256),
          Math.floor(Math.random() * 256),
        );
      ops.setPenColor(entity, random());
      ops.setFillColor(entity, random());
    },

    setFillColor(entity: Entity, colour: string): void {
      const paint = ensureBrush(entity, 'paint');
      startStroke(entity, 'paint');
      paint.color = vm.cast.hexColor(colour);
    },

    changeThickness(entity: Entity, value: number): void {
      const brush = ensureBrush(entity, 'brush');
      startStroke(entity, 'brush');
      brush.thickness = Math.max(1, brush.thickness + value);
    },

    setThickness(entity: Entity, value: number): void {
      const brush = ensureBrush(entity, 'brush');
      startStroke(entity, 'brush');
      // Entry's set_thickness stores the value unclamped, unlike change_thickness.
      brush.thickness = value;
    },

    // Both transparency blocks move the pen and the fill together, unlike the
    // colour and thickness blocks which each touch only their own state.
    changePenOpacity(entity: Entity, value: number): void {
      for (const which of ['brush', 'paint'] as const) {
        const state = ensureBrush(entity, which);
        startStroke(entity, which);
        state.opacity = cast.clamp(state.opacity + value, 0, 100);
      }
    },

    setPenOpacity(entity: Entity, value: number): void {
      for (const which of ['brush', 'paint'] as const) {
        const state = ensureBrush(entity, which);
        startStroke(entity, which);
        state.opacity = cast.clamp(value, 0, 100);
      }
    },

    eraseAll(entity: Entity): void {
      if (entity.brush) {
        entity.brush.strokes = [];
        entity.brush.path = entity.brush.stop ? [] : [entity.x, entity.y];
      }
      if (entity.paint) {
        entity.paint.strokes = [];
        entity.paint.path = entity.paint.stop ? [] : [entity.x, entity.y];
      }
      entity.stamps = [];
      vm.renderer?.eraseAll?.(entity);
    },

    stamp(entity: Entity): void {
      entity.stamps.push({
        picture: entity.picture,
        x: entity.x,
        y: entity.y,
        regX: entity.regX,
        regY: entity.regY,
        scaleX: entity.scaleX,
        scaleY: entity.scaleY,
        rotation: entity.rotation,
        alpha: entity.effect.alpha,
      });
      vm.renderer?.stamp?.(entity);
    },

    // -----------------------------------------------------------------------
    //  Data tables
    // -----------------------------------------------------------------------
    tableAppend(index: number, property: string): void {
      const table = vm.tables[index];
      if (!table) {
        return;
      }
      if (property === 'ROW') {
        table.appendRow();
      } else {
        table.appendCol();
      }
    },

    tableInsert(index: number, at: number, property: string): void {
      const table = vm.tables[index];
      if (!table) {
        return;
      }
      if (property === 'ROW') {
        table.insertRow(at - 1);
      } else {
        table.insertCol(at);
      }
    },

    tableDelete(index: number, at: number, property: string): void {
      const table = vm.tables[index];
      if (!table) {
        return;
      }
      if (property === 'ROW') {
        table.deleteRow(at - 1);
      } else {
        table.deleteCol(at);
      }
    },

    tableSet(index: number, row: number, col: unknown, value: unknown): void {
      const table = vm.tables[index];
      const column = columnIndex(col);
      if (table && table.isExist(row - 1, column)) {
        table.replaceValue(row - 1, column, value as string | number);
      }
    },

    tableSetCell(index: number, cell: unknown, value: unknown): void {
      const table = vm.tables[index];
      if (!table) {
        return;
      }
      const { row, col } = cellToRowCol(String(cell ?? '').toUpperCase());
      if (table.isExist(row, col)) {
        table.replaceValue(row, col, value as string | number);
      }
    },

    tableCount(index: number, property: string): number {
      const table = vm.tables[index];
      if (!table) {
        return 0;
      }
      if (property === 'ROW') {
        return table.rows.length + 1;
      }
      if (property === 'COL') {
        return table.fields.length;
      }
      return 0;
    },

    tableValue(index: number, row: number, col: unknown): string | number | null {
      return vm.tables[index]?.getValue(row - 1, columnIndex(col)) ?? null;
    },

    /** `num(tableValue(...))` from the table's cache (fast paths, a number slot). */
    tableNumber(index: number, row: number, col: unknown): number {
      const table = vm.tables[index];
      return table ? table.numberAt(row - 1, columnIndex(col)) : 0;
    },

    /** `tableValue` as a list position, from the table's cache (fast paths). */
    tableIndex(index: number, row: number, col: unknown): string | number | null {
      const table = vm.tables[index];
      return table ? table.indexAt(row - 1, columnIndex(col)) : null;
    },

    tableLastValue(index: number, col: unknown): string | number | null {
      const table = vm.tables[index];
      if (!table) {
        return null;
      }
      return table.getValue(table.rows.length, columnIndex(col));
    },

    tableCellValue(index: number, cell: unknown): string | number | null {
      const table = vm.tables[index];
      if (!table) {
        return null;
      }
      const { row, col } = cellToRowCol(String(cell ?? '').toUpperCase());
      return table.getValue(row, col);
    },

    /** `테이블 창 열기` — entry keeps running while the window stands. */
    showTable(index: number, seconds?: number): void {
      vm.openTable(vm.tables[index] ?? null, seconds);
    },

    /** `테이블 차트 창 열기`: Entry counts charts from 0. */
    showChart(index: number, chart: unknown): void {
      vm.openTable(vm.tables[index] ?? null, undefined, Math.max(0, Math.floor(Number(chart) || 0)));
    },

    closeTable(): void {
      vm.openTable(null);
    },

    tableCalc(index: number, col: unknown, calc: string): number {
      const table = vm.tables[index];
      if (!table) {
        return 0;
      }
      const values = table.column(columnIndex(col));
      const total = values.length;
      if (!total) {
        return 0;
      }
      const sum = values.reduce((a, b) => a + b, 0);
      switch (calc) {
        case 'SUM':
          return sum;
        case 'MAX':
          return values.reduce((a, b) => Math.max(a, b));
        case 'MIN':
          return values.reduce((a, b) => Math.min(a, b));
        case 'AVG':
          return sum / total;
        case 'STDEV': {
          const mean = sum / total;
          const variance = values.reduce((acc, x) => acc + (x - mean) ** 2, 0) / total;
          return Math.sqrt(variance);
        }
        default:
          return 0;
      }
    },

    tableCoefficient(index: number, x: unknown, y: unknown): number {
      const table = vm.tables[index];
      if (!table) {
        return 0;
      }
      return table.coefficient(columnIndex(x) - 1, columnIndex(y) - 1);
    },

    tableLookup(index: number, field: unknown, value: unknown, returnField: unknown): string | number | null {
      const table = vm.tables[index];
      if (!table) {
        return null;
      }
      const col = columnIndex(field);
      const returnCol = columnIndex(returnField);
      for (let row = 0; row <= table.rows.length; row += 1) {
        // eslint-disable-next-line eqeqeq
        if (table.getValue(row, col) == value) {
          return table.getValue(row, returnCol);
        }
      }
      return null;
    },

    // -----------------------------------------------------------------------
    //  Text to speech
    // -----------------------------------------------------------------------
    speak(entity: Entity, text: string): void {
      vm.speech?.speak(text, entity.voice);
    },

    *speakWait(entity: Entity, text: string) {
      const done = vm.speech?.speak(text, entity.voice);
      if (!done) {
        return;
      }
      let finished = false;
      void done.then(() => {
        finished = true;
      });
      while (!finished) {
        yield 0;
      }
    },

    setVoice(entity: Entity, speaker: string, speed: unknown, pitch: unknown): void {
      entity.voice = { speaker, speed: Number(speed) || 0, pitch: Number(pitch) || 0, volume: 1 };
    },

    // -----------------------------------------------------------------------
    //  Translation
    // -----------------------------------------------------------------------
    *translate(sourceName: string, text: string, targetName: string): Generator<number, string> {
      const source = languageCode(String(sourceName));
      const target = languageCode(String(targetName));
      // `checkText` — entry answers with the reason rather than a translation.
      if (!text) {
        return NO_SENTENCE;
      }
      if (text.length > TRANSLATE_MAX_CHARS) {
        return SENTENCE_TOO_LONG;
      }
      // Entry does not call out when both ends name the same language.
      if (String(source) === String(target)) {
        return text;
      }
      const answer = vm.translator?.translate(text, String(source), String(target));
      if (!answer) {
        return UNKNOWN_SENTENCE;
      }
      return yield* settle(answer, UNKNOWN_SENTENCE);
    },

    *detectLanguage(text: string): Generator<number, string> {
      if (!text) {
        return NO_SENTENCE;
      }
      if (text.length > TRANSLATE_MAX_CHARS) {
        return SENTENCE_TOO_LONG;
      }
      const answer = vm.translator?.detect(text);
      if (!answer) {
        return UNKNOWN_SENTENCE;
      }
      const code = yield* settle(answer, '');
      return LANGUAGE_NAMES[code] ?? UNKNOWN_SENTENCE;
    },

    // -----------------------------------------------------------------------
    //  Expansion api blocks
    // -----------------------------------------------------------------------
    /** Weather, festival, disaster alert and guideline blocks; the script waits for the answer. */
    *expansion(type: string, args: unknown[]): Generator<number, string | number | boolean> {
      let value: string | number | boolean = '';
      let done = false;
      void vm.expansion.call(type, args).then(
        (result) => { value = result; done = true; },
        () => { done = true; },
      );
      while (!done) {
        yield 0;
      }
      return value;
    },

    /** `get_korea_area_code`: the area code, or '' where Entry finds none. */
    koreaAreaCode(state: unknown, sub: unknown): string {
      return koreaAreaCode(String(state), String(sub)) ?? '';
    },

    /** Reports a call to a function in `vm.reportCalls`, then hands its arguments on unchanged. */
    funcCall(id: string, args: unknown[]): unknown[] {
      vm.onFunctionCall?.(id, args);
      return args;
    },

    // -----------------------------------------------------------------------
    //  Speech recognition
    // -----------------------------------------------------------------------
    /** `speech_to_text_convert` (seconds null) and `timed_speech_to_text_convert`. */
    *listen(language: string, seconds: number | null): Generator<number, void> {
      if (vm.sttListening) {
        return;
      }
      const label = STT_LANGUAGES[language];
      if (label) {
        vm.sttLabel = `음성 인식:${label}`;
      }
      const recognizer = vm.recognizer;
      if (!recognizer) {
        vm.sttValue = '-';
        return;
      }
      const ms = seconds === null ? STT_LIMIT_MS : Math.min(60, Math.max(1, seconds)) * 1000;
      vm.sttListening = true;
      // A refused or missing microphone hears nothing; the work carries on.
      const heard = yield* awaitPromise(recognizer.recognize(language, ms, seconds !== null).catch(() => ''));
      vm.sttListening = false;
      vm.sttValue = heard || '-';
    },

    showStt(show: boolean): void {
      vm.sttVisible = show;
    },

    sttValue(): string {
      return vm.sttValue;
    },

    *hasMicrophone(): Generator<number, boolean> {
      const recognizer = vm.recognizer;
      return recognizer ? yield* awaitPromise(recognizer.hasMicrophone().catch(() => false)) : false;
    },

    *microphoneVolume(): Generator<number, number> {
      // `AudioUtils.currentVolume` is -1 until an input is running.
      const recognizer = vm.recognizer;
      return recognizer ? yield* awaitPromise(recognizer.volume().catch(() => -1)) : -1;
    },

    // -----------------------------------------------------------------------
    //  Timer
    // -----------------------------------------------------------------------
    timerAction(action: string): void {
      if (action === 'START') {
        vm.startTimer();
      } else if (action === 'STOP') {
        vm.pauseTimer();
      } else {
        vm.resetTimer();
      }
    },

    showTimer(visible: boolean): void {
      vm.timerVisible = visible;
    },

    timerValue(): number {
      return vm.timerValue();
    },

    /** Ticks since the run began. A script that has given up a frame sees a new one. */
    frame(): number {
      return vm.frame;
    },

    /** Runs a loop on the graphics card; null when the processor has to (`gpu/runner.ts`). */
    gpuRun(at: number, inputs: unknown[]): number[] | null {
      return vm.gpu?.run(at, inputs) ?? null;
    },

    /** Puts away what the card worked out, after the last round has run here. */
    gpuSettle(at: number): void {
      vm.gpu?.settle(at);
    },

    /** Brings the lists the next block touches back from the card. */
    gpuSync(at: number): void {
      vm.gpu?.sync(at);
    },

    /** The processor finished a loop the card may take over. */
    gpuCheck(at: number): void {
      vm.gpu?.check(at);
    },

    /** What a plain function throws when one of its loops will not end inside a frame. */
    spinOut(): Error {
      return new Error('한 프레임 안에서 끝나지 않는 반복이 있어 이 코드를 멈췄습니다');
    },

    // -----------------------------------------------------------------------
    //  Calculation
    // -----------------------------------------------------------------------
    random(left: string, right: string): number | string {
      const low = Math.min(Number(left), Number(right));
      const high = Math.max(Number(left), Number(right));
      const isFloat = /\d+\.\d+$/.test(left) || /\d+\.\d+$/.test(right);
      if (isFloat) {
        return (Math.random() * (high - low) + low).toFixed(2);
      }
      return Math.floor(Math.random() * (high - low + 1) + low);
    },

    mathOp(value: number, rawOperator: string): number {
      let operator = rawOperator;
      if (operator.indexOf('_') > 0) {
        operator = operator.split('_')[0]!;
      }
      switch (operator) {
        case 'square':
          return value * value;
        case 'factorial':
          return factorial(value);
        case 'root':
          return Math.sqrt(value);
        case 'log':
          return Math.log(value) / Math.LN10;
        case 'ln':
          return Math.log(value);
        case 'asin':
        case 'acos':
        case 'atan':
          return ((Math[operator](value) as number) * 180) / Math.PI;
        case 'sin':
        case 'cos':
        case 'tan':
          return preciseTrig(value, operator);
        case 'unnatural': {
          const fraction = vm.cast.subNum(value, Math.floor(value));
          return value < 0 && fraction !== 0 ? 1 - fraction : fraction;
        }
        case 'abs':
          return Math.abs(value);
        case 'floor':
          return Math.floor(value);
        case 'ceil':
          return Math.ceil(value);
        case 'round':
          return Math.round(value);
        default:
          return Math.round(value);
      }
    },

    quotient(left: number, right: number, operator: string): number {
      if (operator === 'QUOTIENT') {
        return Math.floor(left / right);
      }
      return left - right * Math.floor(left / right);
    },

    mouseCoordinate(axis: string): number {
      return axis === 'x' ? vm.mouseX : vm.mouseY;
    },

    objectProperty(entity: Entity, targetId: string, property: string): string | number {
      const target = targetId === 'self' ? entity : entityFor(targetId);
      if (!target) {
        return 0;
      }
      switch (property) {
        case 'x':
          return target.x;
        case 'y':
          return target.y;
        case 'rotation':
          return target.rotation;
        case 'direction':
          return target.direction;
        case 'picture_index':
          return target.target.pictures.indexOf(target.picture!) + 1;
        case 'size':
          return cast.fixed(target.getSize(), 1);
        case 'picture_name':
          return target.picture?.name ?? '';
        default:
          return 0;
      }
    },

    distanceTo(entity: Entity, targetId: string): number {
      const point = ops.pointOf(targetId);
      if (!point) {
        return 0;
      }
      return Math.sqrt((entity.x - point.x) ** 2 + (entity.y - point.y) ** 2);
    },

    dateValue(unit: string): number {
      const now = new Date();
      switch (unit) {
        case 'YEAR':
          return now.getFullYear();
        case 'MONTH':
          return now.getMonth() + 1;
        case 'DAY':
          return now.getDate();
        case 'HOUR':
          return now.getHours();
        case 'MINUTE':
          return now.getMinutes();
        case 'DAY_OF_WEEK':
          return now.getDay();
        default:
          return now.getSeconds();
      }
    },

    charAt(text: string, index: number): string {
      return text[index - 1] ?? '';
    },

    substring(text: string, start: number, end: number): string {
      const from = start - 1;
      const to = end - 1;
      return text.substring(Math.min(from, to), Math.max(from, to) + 1);
    },

    changeCase(text: string, mode: string): string {
      if (mode === 'toUpperCase') {
        return text.toUpperCase();
      }
      if (mode === 'toLowerCase') {
        return text.toLowerCase();
      }
      return text;
    },

    rgbToHex(r: number, g: number, b: number): string {
      return cast.rgbToHex(r, g, b);
    },

    hexToRgb(hex: unknown, channel: string): number {
      const rgb = cast.hexToRgb(hex);
      return rgb[channel as 'r' | 'g' | 'b'] ?? 0;
    },

    // -----------------------------------------------------------------------
    //  Judgement
    // -----------------------------------------------------------------------
    isClicked(): boolean {
      return vm.mouseDown;
    },

    isObjectClicked(entity: Entity): boolean {
      return vm.clickedEntityId === entity.id;
    },

    isKeyPressed(code: unknown): boolean {
      return vm.pressedKeys.has(Number(code));
    },

    isType(value: string, type: string): boolean {
      if (type === 'number' || type === '숫자') {
        return cast.isNumber(value);
      }
      if (type === 'en' || type === '영어' || type === '영문') {
        return /^[a-zA-Z]+$/.test(value);
      }
      if (type === 'ko' || type === '한글') {
        return /^[ㄱ-ㅎ|ㅏ-ㅣ|가-힣]+$/.test(value);
      }
      return false;
    },

    touching(entity: Entity, targetId: string): boolean {
      if (!entity.visible) {
        return false;
      }
      if (/wall/.test(targetId)) {
        return vm.collision.touchingWall(entity, targetId, TOUCH_THRESHOLD);
      }
      if (targetId === 'mouse') {
        // Before the pointer has been over the stage it is at the canvas's top left (world 0, 0).
        if (!vm.pointerSeen) {
          return vm.collision.touchingMouse(entity, 0, 0);
        }
        return vm.collision.touchingMouse(
          entity,
          vm.mouseX * stage.scale + stage.worldWidth / 2,
          -vm.mouseY * stage.scale + stage.worldHeight / 2,
        );
      }
      const target = targetFor(targetId);
      if (!target) {
        return false;
      }
      return vm.collision.touchingTarget(entity, target, TOUCH_THRESHOLD);
    },

    isBoostMode(): boolean {
      return vm.boost;
    },

    isDeviceType(device: string): boolean {
      if (device !== 'desktop') {
        return vm.deviceType === device;
      }
      return vm.deviceType !== 'mobile' && vm.deviceType !== 'tablet';
    },

    isTouchSupported(): boolean {
      return vm.touch;
    },

    // Entry answers `window.user.username`/`.nickname`, and a space when nobody
    // is signed in. A runner off the site has no such window, so it says who it
    // is instead of pretending to be a signed-in reader with a blank name.
    userId(): string {
      if (!vm.user) {
        return GUEST;
      }
      return vm.maskUserId ? maskedUserId(vm.user.id) : vm.user.id;
    },

    nickname(): string {
      return vm.user?.nickname ?? GUEST;
    },
  };

  return ops;
}

/** The list operations, replaced on fast-path works by `packedListOps`. */
export const LIST_OPS = [
  'listValue',
  'listLength',
  'listIncludes',
  'listAppend',
  'listRemove',
  'listInsert',
  'listReplace',
] as const;

export type ListOps = Pick<Ops, (typeof LIST_OPS)[number]>;

/**
 * List operations over `Variable.values` (bare items, see `Variable.pack`).
 * Same results as the record-based ones; a list that is not packed goes to those.
 */
export function packedListOps(vm: Vm, plain: ListOps): ListOps {
  /** `Entry.getListRealIndex` over a packed list. */
  function at(raw: unknown, values: Array<string | number>): number {
    if (typeof raw === 'string') {
      if (raw === 'FIRST') {
        return 1;
      }
      if (raw === 'LAST') {
        return values.length;
      }
      if (raw === 'RANDOM') {
        return Math.floor(Math.random() * values.length) + 1;
      }
    }
    return Number(raw);
  }

  /** The list with its items on this side. */
  function own(index: number, entity: Entity): Variable | null {
    const list = vm.variableAt(index, entity);
    list?.sync?.();
    return list;
  }

  return {
    listValue(entity: Entity, index: number, raw: unknown): string | number {
      const values = vm.variableAt(index, entity)?.values;
      if (!values) {
        return plain.listValue(entity, index, raw);
      }
      return values[at(raw, values) - 1] ?? 0;
    },

    listLength(entity: Entity, index: number): number {
      const list = vm.variableAt(index, entity);
      return list ? list.size : 0;
    },

    listIncludes(entity: Entity, index: number, data: string): boolean {
      const values = own(index, entity)?.values;
      if (!values) {
        return plain.listIncludes(entity, index, data);
      }
      for (const item of values) {
        if (String(item) === data) {
          return true;
        }
      }
      return false;
    },

    listAppend(entity: Entity, index: number, value: unknown): void {
      const list = own(index, entity);
      if (!list?.values) {
        plain.listAppend(entity, index, value);
        return;
      }
      list.values.push(value as string | number);
      list.touch();
      list.onStoreChange?.({ type: 'append', data: value as string | number });
    },

    listRemove(entity: Entity, index: number, raw: unknown): void {
      const list = own(index, entity);
      const values = list?.values;
      if (!values) {
        plain.listRemove(entity, index, raw);
        return;
      }
      const spot = at(raw, values);
      if (spot >= 1 && spot <= values.length) {
        values.splice(spot - 1, 1);
        list.touch();
        list.onStoreChange?.({ type: 'delete', index: spot - 1 });
      }
    },

    listInsert(entity: Entity, index: number, raw: unknown, value: unknown): void {
      const list = own(index, entity);
      const values = list?.values;
      if (!values) {
        plain.listInsert(entity, index, raw, value);
        return;
      }
      const spot = at(raw, values);
      if (spot >= 1 && spot <= values.length + 1) {
        values.splice(spot - 1, 0, value as string | number);
        list.touch();
        list.onStoreChange?.({ type: 'insert', index: spot - 1, data: value as string | number });
      }
    },

    listReplace(entity: Entity, index: number, raw: unknown, value: unknown): void {
      const list = vm.variableAt(index, entity);
      const values = list?.values;
      if (!values) {
        plain.listReplace(entity, index, raw, value);
        return;
      }
      const spot = at(raw, values);
      if (spot >= 1 && spot <= values.length) {
        values[spot - 1] = value as string | number;
        list.touch();
        list.onStoreChange?.({ type: 'replace', index: spot - 1, data: value as string | number });
      }
    },
  };
}

function dialogText(message: unknown): string {
  let text: unknown = message;
  if (text === '') {
    text = '    ';
  } else if (typeof text === 'boolean') {
    text = text ? 'True' : 'False';
  } else {
    text = `${text}`;
  }
  return wrapDialog(String(roundedDecimals(text, 3)));
}

/**
 * `new Entry.Dialog` — `message.match(/.{1,15}/g).join('\n')`. Every bubble is
 * broken every 15 characters, so a long line never widens the balloon past the
 * stage. The same regex drops the line breaks already in the text, because `.`
 * does not match them.
 */
function wrapDialog(text: string): string {
  return text.match(/.{1,15}/g)?.join('\n') ?? text;
}

/** `Entry.getMaxFloatPoint`. */
function maxFloatPoint(numbers: Array<string | number>): number {
  let max = 0;
  for (const value of numbers) {
    const text = String(value);
    const dot = text.indexOf('.');
    if (dot !== -1) {
      max = Math.max(max, text.length - dot - 1);
    }
  }
  return Math.min(max, 20);
}
