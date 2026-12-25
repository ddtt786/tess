/**
 * @fileoverview Browser entry of tessvm: attaches renderer, audio and input and runs the frame loop.
 * UI that needs no canvas (answer input, start button, status) stays HTML.
 */
import { openGpu } from '../gpu/device.ts';
import { openWebGpu } from '../gpu/webgpu.ts';
import { Vm, type EntryProjectLike, type EntryUser, type VariableStore } from '../runtime/engine.ts';
import { PixiRenderer } from '../render/renderer.ts';
import { EntryTtsEngine, WebAudioEngine } from '../audio/sound.ts';
import { EntryTranslator } from './translate.ts';
import { EntryExpansionApi } from './expansion-api.ts';
import { EntrySpeechRecognizer } from './speech-recognition.ts';
import { mountChartWindow } from './chart-view.ts';
import { LIST_MIN_SIZE } from '../render/overlay.ts';
import { setStageSize, stage, type Entity } from '../runtime/model.ts';
import { localVariableStore } from './store.ts';
import { dexieSaveStore } from './save-store.ts';
import type { SaveHost } from '../runtime/save.ts';
import { fingerprint } from '../kernel/plan.ts';
import { bindExtras } from './extras.ts';

export interface BootOptions {
  projectUrl?: string;
  project?: EntryProjectLike;
  container?: HTMLElement;
  /** Off by default — a work waits to be started, the way entry's player does. */
  autoStart?: boolean;
  /** Function ids whose calls go to `vm.onFunctionCall`. */
  reportCalls?: ReadonlySet<string>;
  /**
   * Scene a run starts on, by id or by name. Left unset, a work starts at its
   * first scene; an editor passes the scene being worked on.
   */
  scene?: string;
  /** Scenes entered as another scene instead, by id (`Vm.setSceneRedirects`). */
  sceneRedirects?: Record<string, string>;
  quality?: number;
  /** Overrides the project's own `speed`; leave unset to follow it. */
  fps?: number;
  showStats?: boolean;
  /** What `boost_mode?` answers. Off by default. */
  boost?: boolean;
  /** Stage size in entry units. Entry's own stage is 480×270. */
  stageWidth?: number;
  stageHeight?: number;
  /**
   * Where key events are read from. `window` by default; a focusable element
   * keeps the keys to the player when the page around it has its own inputs.
   */
  keyTarget?: HTMLElement;
  /** Take the vector costume where the work has one. On unless turned off. */
  svg?: boolean;
  /** Who `아이디` and `닉네임` answer with. Left unset, both answer `guest`. */
  user?: EntryUser | null;
  /** Hides all but the first two letters of the id. On unless turned off. */
  maskUserId?: boolean;
  /**
   * Where a built wasm kernel is served, for a page that has one behind it.
   * Left unset, the kernel runs in javascript instead — which is what a page
   * on someone else's site has. `null` turns the whole thing off and leaves
   * every function to the block runner.
   */
  kernelUrl?: string | null;
  /**
   * The fingerprint of that kernel, for a page whose host cannot mark the file
   * itself — an exported bundle on a plain static server, or a single file.
   * Left unset, the mark comes from the `x-tessvm-kernel` response header.
   */
  kernelFingerprint?: string | null;
  /**
   * Where the integer kernel (`kernel/int-plan.ts`) is served. Unset or null
   * leaves those functions to the block runner and the kernel above.
   */
  intKernelUrl?: string | null;
  /** Called while the work's files come in, before it is allowed to run. */
  onProgress?(loaded: number, total: number): void;
  /**
   * Where shared and real-time variables are kept. Left unset, the browser's own
   * storage holds them; `null` keeps them for the life of the runner only.
   */
  store?: VariableStore | null;
  /**
   * Where the `store` names are kept. Left unset, IndexedDB holds them through
   * Dexie; `null` turns saving off altogether and `can_save` then says no.
   */
  saveStore?: SaveHost | null;
  /**
   * Hold the work until every costume and sound is in. On by default. Turned
   * off, the runner is ready as soon as it is built and the files stream in
   * behind it — a fast start in exchange for the first moments not being exact.
   */
  waitForAssets?: boolean;
}

export interface TessVmHandle {
  vm: Vm;
  renderer: PixiRenderer;
  audio: WebAudioEngine;
  /** Live stage metrics — read `stage.width` · `stage.height`. */
  stage: typeof stage;
  /** What this runner started with; the debug panel's "as it really is" restores these. */
  defaultBoost: boolean;
  defaultTouch: boolean;
  defaultDeviceType: 'desktop' | 'tablet' | 'mobile';
  defaultUser: EntryUser | null;
  defaultMaskUserId: boolean;
  start(): void;
  stop(): void;
  pause(): void;
  /** Re-fits the canvas after the window or the quality setting changed. */
  relayout(): void;
  /** Resizes the stage itself, in entry units. */
  setStageSize(width: number, height: number): void;
  /** Ends the frame loop and releases the canvas, the audio and the listeners. */
  dispose(): void;
}

/** Legacy key codes entry stores in `when_some_key_pressed`. */
const KEY_CODES: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17,
  ControlRight: 17, AltLeft: 18, AltRight: 18, CapsLock: 20, Escape: 27, Space: 32,
  PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38,
  ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46,
  Digit0: 48, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52, Digit5: 53,
  Digit6: 54, Digit7: 55, Digit8: 56, Digit9: 57,
  KeyA: 65, KeyB: 66, KeyC: 67, KeyD: 68, KeyE: 69, KeyF: 70, KeyG: 71, KeyH: 72,
  KeyI: 73, KeyJ: 74, KeyK: 75, KeyL: 76, KeyM: 77, KeyN: 78, KeyO: 79, KeyP: 80,
  KeyQ: 81, KeyR: 82, KeyS: 83, KeyT: 84, KeyU: 85, KeyV: 86, KeyW: 87, KeyX: 88,
  KeyY: 89, KeyZ: 90,
  Numpad0: 96, Numpad1: 97, Numpad2: 98, Numpad3: 99, Numpad4: 100, Numpad5: 101,
  Numpad6: 102, Numpad7: 103, Numpad8: 104, Numpad9: 105,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, F7: 118, F8: 119,
  F9: 120, F10: 121, F11: 122, F12: 123,
  Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191,
  Backquote: 192, BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222,
};

function keyCodeOf(event: KeyboardEvent): number {
  const mapped = KEY_CODES[event.code];
  if (mapped !== undefined) {
    return mapped;
  }
  return event.keyCode || 0;
}

/**
 * A worker that only ticks. Timers on a hidden page are clamped to one wake-up
 * a second (and one a minute after a while), but a dedicated worker's are not,
 * so this is what keeps the frames coming while the tab is in the background.
 */
const TICKER_WORKER = `let id = 0;
onmessage = (e) => {
  clearInterval(id);
  id = e.data > 0 ? setInterval(() => postMessage(0), e.data) : 0;
};`;

/**
 * Calls `step` once a frame. `requestAnimationFrame` follows the display while
 * the page is visible; the browser stops it altogether once the tab is hidden,
 * so a worker's timer takes over there and the project keeps running. `step`
 * reads the clock itself, so a driver that fires late or unevenly only means
 * the engine catches up on its own.
 */
function startFrameDriver(step: (now: number) => void): () => void {
  const INTERVAL = 1000 / 60;
  let raf = 0;
  let timer = 0;
  let worker: Worker | null = null;

  const tick = () => step(performance.now());
  const loop = () => {
    raf = requestAnimationFrame(loop);
    tick();
  };

  const makeWorker = () => {
    try {
      const url = URL.createObjectURL(new Blob([TICKER_WORKER], { type: 'text/javascript' }));
      const made = new Worker(url);
      URL.revokeObjectURL(url);
      made.onmessage = tick;
      return made;
    } catch (error) {
      // Blob workers can be barred (a page CSP, a hardened browser). A plain
      // timer still runs in the background, just at whatever rate it is held to.
      return null;
    }
  };

  const startBackground = () => {
    if (worker || timer) {
      return;
    }
    worker = makeWorker();
    if (worker) {
      worker.postMessage(INTERVAL);
    } else {
      timer = window.setInterval(tick, INTERVAL);
    }
  };

  const stopBackground = () => {
    worker?.terminate();
    worker = null;
    if (timer) {
      clearInterval(timer);
      timer = 0;
    }
  };

  const follow = () => {
    if (document.hidden) {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      startBackground();
      return;
    }
    stopBackground();
    if (!raf) {
      raf = requestAnimationFrame(loop);
    }
  };

  document.addEventListener('visibilitychange', follow);
  follow();

  return () => {
    document.removeEventListener('visibilitychange', follow);
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    stopBackground();
  };
}

/**
 * What names this work in storage. A work loaded from playentry carries its own
 * id; one built from a file is named by what it calls itself.
 */
function storeKey(project: EntryProjectLike): string {
  const raw = (project as { id?: unknown; name?: unknown }).id ?? (project as { name?: unknown }).name;
  return String(raw ?? 'project').slice(0, 120);
}

/** The built module the run server left for the page, when there is a server. */
async function fetchKernel(
  url: string | null | undefined,
  given: string | null | undefined,
): Promise<{ module: WebAssembly.Module; fingerprint: string } | null> {
  if (!url) {
    return null;
  }
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return null;
    }
    const mark = response.headers.get('x-tessvm-kernel') ?? given;
    if (!mark) {
      return null;
    }
    return { module: await WebAssembly.compile(await response.arrayBuffer()), fingerprint: mark };
  } catch {
    return null;
  }
}

export async function boot(options: BootOptions = {}): Promise<TessVmHandle> {
  const container = options.container ?? document.body;
  const project =
    options.project ??
    ((await (await fetch(options.projectUrl ?? '/project.json')).json()) as EntryProjectLike);
  // The page has no moonbit toolchain, so whoever served it builds the kernel
  // and the page takes it only for the plan it works out to be the same one.
  const kernel = await fetchKernel(options.kernelUrl, options.kernelFingerprint);
  const intKernel = await fetchKernel(options.intKernelUrl, null);

  if (options.stageWidth && options.stageHeight) {
    setStageSize(options.stageWidth, options.stageHeight);
  }

  const view = document.createElement('div');
  view.className = 'tessvm-stage';
  container.appendChild(view);
  // The canvas and everything pinned to it live in one box, so the readout
  // below can sit just outside the picture instead of over it.
  const frame = document.createElement('div');
  frame.className = 'tessvm-frame';
  view.appendChild(frame);

  // Boost mode also changes rendering in Entry, so the renderer gets it too.
  const boost = options.boost ?? false;
  const renderer = new PixiRenderer({
    parent: frame,
    quality: options.quality ?? 1,
    svg: options.svg ?? true,
    boost,
  });
  await renderer.init();

  const audio = new WebAudioEngine();
  const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  const deviceType = /Mobi|Android/i.test(navigator.userAgent) ? 'mobile' : 'desktop';
  const vm = new Vm({
    renderer,
    audio,
    speech: new EntryTtsEngine(),
    translator: new EntryTranslator(),
    expansionApi: new EntryExpansionApi(),
    reportCalls: options.reportCalls,
    fps: options.fps,
    boost,
    touch,
    deviceType,
    user: options.user,
    maskUserId: options.maskUserId,
    gpu: openGpu,
    webgpu: openWebGpu,
    store: options.store === null ? null : (options.store ?? localVariableStore(storeKey(project))),
    // A supply that answers null still gets the javascript kernel, which is
    // what a page outside the run server — the extension on playentry — has.
    kernel: options.kernelUrl === null
      ? null
      : (plan) => (kernel && fingerprint(plan.source) === kernel.fingerprint ? kernel.module : null),
    intKernel: intKernel
      ? (plan) => (fingerprint(plan.source) === intKernel.fingerprint ? intKernel.module : null)
      : null,
  });

  vm.load(project);
  if (options.scene) vm.setStartScene(options.scene);
  if (options.sceneRedirects) vm.setSceneRedirects(options.sceneRedirects);
  // `store` names are put back before the work is started, the way the save
  // manager puts them back each time a work is played (`runtime/save.ts`).
  vm.save.host = options.saveStore === null ? null : (options.saveStore ?? dexieSaveStore(storeKey(project)));
  await vm.save.load();
  renderer.overlayView?.bind({
    variables: vm.variables,
    ownerName: (objectId) => vm.targetOf(objectId)?.name ?? null,
    ownerScene: (objectId) => vm.targetOf(objectId)?.sceneId ?? null,
    answer: () => vm.answer,
    answerVisible: () => vm.answerVisible,
    timer: () => vm.timerValue(),
    timerVisible: () => vm.timerVisible,
    stt: () => ({ label: vm.sttLabel, value: vm.sttValue, visible: vm.sttVisible }),
    scene: () => vm.currentSceneId,
  });
  // Nothing runs until every costume and every sound is in. Entry holds a work
  // behind its loading bar for the same reason: a file that arrives after the
  // work has started arrives at the wrong moment — a sound asked for while it
  // was still coming would begin after the stop or the scene change that was
  // meant to silence it, and a costume would pop in a frame late.
  //
  // `waitForAssets: false` gives that up for a start with nothing in front of
  // it. The files are asked for all the same and they arrive while the work is
  // already up; a sprite whose costume is not in yet draws nothing, and so is
  // not there to touch either, until it lands.
  const sounds = vm.targets.flatMap((target) => target.sounds);
  const waitForAssets = options.waitForAssets ?? true;
  // Progress is reported either way, so a host that does not wait can still tell when the files are in.
  const total = PixiRenderer.costumeCount(vm.targets) + sounds.length;
  let loaded = 0;
  const arrived = () => {
    loaded += 1;
    options.onProgress?.(loaded, total);
  };
  options.onProgress?.(0, total);
  // Both are started either way — only the waiting is optional. Each keeps its
  // own per-file failures, so these settle whatever the network does.
  const costumes = renderer
    .preload(vm.targets, vm.currentSceneId, arrived)
    .catch(() => undefined);
  const files = audio.preload(sounds, 6, arrived).catch(() => undefined);
  if (waitForAssets) {
    await Promise.all([costumes, files]);
  }
  // Paint the opening frame even when the project is not started yet, then
  // measure the text boxes again once the entry web fonts have arrived.
  renderer.flush();
  void renderer.waitForFonts();

  const question = makeQuestionField(frame, (value) => {
    vm.pendingAnswer = value;
  });
  const originalShow = renderer.showQuestion.bind(renderer);
  renderer.showQuestion = (text: string) => {
    originalShow(text);
    question.show();
  };
  const originalHide = renderer.hideQuestion.bind(renderer);
  renderer.hideQuestion = () => {
    originalHide();
    question.hide();
  };

  // Table and chart windows are HTML popups like Entry's, not drawn on the canvas.
  const stopRun = () => {
    vm.stop();
    vm.reset();
    renderer.flush();
  };
  const chartWindow = mountChartWindow(frame, () => vm.openTable(null), {
    stop: stopRun,
    togglePause: () => {
      if (vm.state === 'run') vm.pause();
      else if (vm.state === 'pause') vm.start();
    },
    paused: () => vm.state === 'pause',
  });
  renderer.showTable = (table, chart = null) => {
    if (table && chart !== null && table.charts?.[chart]) {
      chartWindow.show(table, chart);
    } else if (table && chart === null) {
      chartWindow.showTable(table, vm.tables);
    } else {
      chartWindow.hide();
    }
  };

  const cleanups: Array<() => void> = [];
  // The clipboard, the cursor and the pointer the work can ask for; a work that
  // names none of them binds listeners that never fire.
  const extras = bindExtras(vm, renderer, frame, view, cleanups);
  cleanups.push(() => extras.dispose());
  const recognizer = new EntrySpeechRecognizer(extras.askMicrophone, frame);
  vm.recognizer = recognizer;
  cleanups.push(() => recognizer.dispose());
  const syncCursor = bindInput(
    vm,
    renderer,
    view,
    options.keyTarget ?? window,
    cleanups,
    extras.cursor,
  );

  // The canvas is fitted into the box the host gives us, and that box holds the
  // canvas: writing a new canvas size from inside a ResizeObserver callback
  // feeds straight back into the same observer. Two things break that loop —
  // a box that has not changed is not laid out again, and the layout itself is
  // written in a later frame instead of inside the observation pass.
  let lastWidth = 0;
  let lastHeight = 0;
  const layout = (force: boolean) => {
    const width = view.clientWidth || stage.worldWidth;
    const height = view.clientHeight || stage.worldHeight;
    if (!force && width === lastWidth && height === lastHeight) {
      return;
    }
    lastWidth = width;
    lastHeight = height;
    const fitted = renderer.layout(width, height);
    if (fitted) {
      frame.style.setProperty('--tessvm-stage-width', `${fitted.width}px`);
    }
  };
  const resize = () => layout(true);
  let queued = 0;
  const layoutSoon = () => {
    if (queued) {
      return;
    }
    queued = requestAnimationFrame(() => {
      queued = 0;
      layout(false);
    });
  };
  resize();
  window.addEventListener('resize', resize);
  cleanups.push(() => window.removeEventListener('resize', resize));
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(layoutSoon);
    observer.observe(view);
    cleanups.push(() => observer.disconnect());
  }

  const stats = options.showStats ? makeStats(frame) : null;
  let last = performance.now();
  let frames = 0;
  let accumulated = 0;

  // Set by `start`: the next frame only paints, so the press shows before a heavy first tick.
  let paintBeforeTick = false;
  const step = (now: number) => {
    // `advance` reports what it can itself; this is the last net, so a throw
    // from anywhere in a frame ends the run with a reason instead of leaving a
    // frozen canvas and a driver that keeps calling back into the same throw.
    try {
      if (paintBeforeTick && vm.state === 'run') {
        paintBeforeTick = false;
        renderer.flush();
      } else {
        paintBeforeTick = false;
        vm.advance(now);
      }
    } catch (error) {
      vm.fail(error);
    }
    syncCursor();
    chartWindow.sync();
    if (stats) {
      frames += 1;
      accumulated += now - last;
      last = now;
      if (accumulated >= 500) {
        stats.textContent =
          `${Math.round((frames * 1000) / accumulated)} fps · ${vm.frame} tick` +
          ` · ${vm.frameRate}Hz · ${stage.width}×${stage.height}`;
        frames = 0;
        accumulated = 0;
      }
    }
  };
  const stopFrames = startFrameDriver(step);

  const handle: TessVmHandle = {
    vm,
    renderer,
    audio,
    stage,
    defaultBoost: boost,
    defaultTouch: touch,
    defaultDeviceType: deviceType,
    defaultUser: vm.user,
    defaultMaskUserId: vm.maskUserId,
    start: () => {
      // Keys are read from the player, so it has to hold focus before the work
      // can be played at all.
      (options.keyTarget ?? view).focus?.({ preventScroll: true });
      const fresh = vm.state === 'stop';
      vm.start();
      paintBeforeTick = fresh;
    },
    stop: stopRun,
    pause: () => vm.pause(),
    relayout: resize,
    setStageSize(width: number, height: number) {
      setStageSize(width, height);
      renderer.applyStageSize();
      for (const target of vm.targets) {
        target.forEachEntity((entity) => {
          entity.touch();
        });
      }
      resize();
      renderer.flush();
    },
    dispose() {
      vm.gpu?.dispose();
      stopFrames();
      if (queued) {
        cancelAnimationFrame(queued);
        queued = 0;
      }
      for (const undo of cleanups.splice(0)) {
        undo();
      }
      vm.stop();
      audio.close();
      chartWindow.dispose();
      renderer.destroy();
      view.remove();
    },
  };

  if (options.autoStart) {
    vm.start();
  }
  (window as unknown as { tessvm: TessVmHandle }).tessvm = handle;
  return handle;
}

/** Keys that are a modifier themselves, so holding one down is not a chord. */
const MODIFIER_KEY_CODES = new Set([16, 17, 18]);

/** Controls that read keys of their own — the answer field, the player's bar. */
const CONTROL_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A']);

/**
 * Whether the key is the work's rather than the page's.
 *
 * Entry cancels the browser's own action for every key a running work reads
 * (`Entry.Utils.captureKeyEvent`), so space does not scroll the page out from
 * under the stage. A key event targets whatever holds focus, so one that landed
 * on a control is that control's; a ctrl/alt/cmd chord is the browser's.
 */
function worksKey(vm: Vm, event: KeyboardEvent, code: number): boolean {
  // The work is only told about keys while it runs (`Vm.fireEvent`), so the page
  // keeps them whenever it is stopped or held.
  if (code === 0 || vm.state !== 'run') {
    return false;
  }
  if ((event.ctrlKey || event.altKey || event.metaKey) && !MODIFIER_KEY_CODES.has(code)) {
    return false;
  }
  const target = event.target as HTMLElement | null;
  return !target?.isContentEditable && !CONTROL_TAGS.has(target?.tagName ?? '');
}

/**
 * Binds the page's keys and pointer to the vm. Hands back the per-frame job of
 * keeping the cursor in step with what is under it — the stage moves under a
 * still pointer, so a pointer event alone would leave the cursor behind.
 */
function bindInput(
  vm: Vm,
  renderer: PixiRenderer,
  view: HTMLElement,
  keyTarget: HTMLElement | Window,
  cleanups: Array<() => void>,
  /** Cursor `$CURSOR` asked for; it comes before the runner's own. */
  workCursor: () => string,
): () => void {
  const on = <T extends EventTarget>(target: T, type: string, handler: EventListener) => {
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  };
  const toStage = (clientX: number, clientY: number) => {
    const rect = renderer.canvasRect();
    return {
      x: stage.width * ((clientX - rect.left) / rect.width - 0.5),
      y: -stage.height * ((clientY - rect.top) / rect.height - 0.5),
    };
  };

  /** Takes the key off the page: neither its default action nor its listeners. */
  const claim = (event: KeyboardEvent, code: number) => {
    if (worksKey(vm, event, code)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  on(keyTarget, 'keydown', (raw) => {
    const event = raw as KeyboardEvent;
    const code = keyCodeOf(event);
    vm.pressedKeys.add(code);
    // Every keydown raises it, the repeats a held key sends included — entry
    // does the same (`Entry.Utils.captureKeyEvent`), so holding a key runs the
    // script again at whatever rate the browser repeats at.
    vm.fireEvent('keyPress', String(code));
    claim(event, code);
  });
  on(keyTarget, 'keyup', (raw) => {
    const event = raw as KeyboardEvent;
    const code = keyCodeOf(event);
    vm.pressedKeys.delete(code);
    claim(event, code);
  });
  // A window that loses focus never sees the key come back up, whatever the keys
  // are read from.
  on(window, 'blur', () => vm.pressedKeys.clear());

  const move = (clientX: number, clientY: number) => {
    const point = toStage(clientX, clientY);
    vm.mouseX = point.x;
    vm.mouseY = point.y;
    vm.pointerSeen = true;
  };

  // The cursor is only worth working out while the pointer is over the stage.
  let hovering = false;
  on(view, 'pointerenter', () => {
    hovering = true;
  });
  on(view, 'pointerleave', () => {
    hovering = false;
    renderer.setCursor(workCursor());
  });

  // Entry lets a list box be dragged around the stage. It reads pointers through
  // its own drag helper; here there is one pointer path, so a press that lands on
  // a list starts a drag and the work is not told about that press at all.
  type Dragged = Parameters<NonNullable<typeof renderer.overlayView>['scrollTo']>[0];
  let dragging:
    | { variable: Dragged; fromRow: number; fromY: number; rowsPerPixel: number }
    | null = null;
  /** A slide variable's knob, held between the press and the release. */
  let sliding: Dragged | null = null;
  /** A list box being resized by its corner handle. */
  let resizing: { variable: Dragged; fromX: number; fromY: number } | null = null;

  on(view, 'pointermove', (raw) => {
    const event = raw as PointerEvent;
    move(event.clientX, event.clientY);
  });
  on(window, 'pointermove', (raw) => {
    const event = raw as PointerEvent;
    if (resizing) {
      const point = toStage(event.clientX, event.clientY);
      const box = resizing.variable as unknown as { width: number; height: number };
      box.width = Math.max(LIST_MIN_SIZE, point.x - resizing.fromX);
      box.height = Math.max(LIST_MIN_SIZE, -point.y - resizing.fromY);
      renderer.flush();
      return;
    }
    if (sliding) {
      renderer.overlayView?.dragSlider(sliding, toStage(event.clientX, event.clientY).x);
      renderer.flush();
      return;
    }
    if (!dragging) {
      return;
    }
    const point = toStage(event.clientX, event.clientY);
    // The overlay counts y downwards, the stage upwards.
    const rows = (-point.y - dragging.fromY) * dragging.rowsPerPixel;
    renderer.overlayView?.scrollTo(dragging.variable, dragging.fromRow + rows);
    renderer.flush();
  });
  on(view, 'pointerdown', (raw) => {
    const event = raw as PointerEvent;
    move(event.clientX, event.clientY);
    // A press on a slide variable's run moves its knob, the same way entry lets
    // one be set while the work runs. The work is not told about that press.
    const slider = renderer.overlayView?.sliderAt(vm.mouseX, -vm.mouseY);
    if (slider && vm.state === 'run') {
      sliding = slider;
      renderer.overlayView?.dragSlider(slider, vm.mouseX);
      renderer.flush();
      event.preventDefault();
      return;
    }
    // The corner handle resizes the list box, the way entry's does.
    const handle = renderer.overlayView?.listHandleAt(vm.mouseX, -vm.mouseY);
    if (handle) {
      resizing = {
        variable: handle as never,
        fromX: vm.mouseX - (handle.width || 100),
        fromY: -vm.mouseY - (handle.height || 120),
      };
      event.preventDefault();
      return;
    }
    // A press inside a list box takes hold of it and scrolls; the work is not
    // told about that press.
    const list = renderer.overlayView?.listAt(vm.mouseX, -vm.mouseY);
    if (list) {
      dragging = {
        variable: list.variable,
        fromRow: renderer.overlayView!.scrollOf(list.variable),
        fromY: -vm.mouseY,
        rowsPerPixel: list.rowsPerPixel,
      };
      event.preventDefault();
      return;
    }
    vm.mouseDown = true;
    vm.fireEvent('mouse_clicked');
    const hit = pick(vm);
    if (hit) {
      vm.clickedEntityId = hit.id;
      vm.fireEventOn('when_object_click', hit);
    }
  });
  const up = () => {
    if (resizing) {
      resizing = null;
      return;
    }
    if (sliding) {
      sliding = null;
      return;
    }
    if (dragging) {
      dragging = null;
      return;
    }
    // A release outside the stage still clears the press. A release that never
    // began on the stage (a click on the debug panel, say) is not the work's.
    if (!vm.mouseDown && !vm.clickedEntityId) {
      return;
    }
    vm.mouseDown = false;
    vm.fireEvent('mouse_click_cancled');
    const clicked = vm.clickedEntityId;
    vm.clickedEntityId = null;
    if (clicked) {
      const entity = vm.targets
        .flatMap((target) => [target.entity, ...target.clones])
        .find((candidate) => candidate.id === clicked);
      if (entity) {
        vm.fireEventOn('when_object_click_canceled', entity);
      }
    }
  };
  on(window, 'pointerup', up);
  on(window, 'pointercancel', up);

  /** What `$CURSOR` last put on the canvas, so giving it back is noticed. */
  let forced = '';
  return () => {
    const asked = workCursor();
    if (asked) {
      forced = asked;
      renderer.setCursor(asked);
      return;
    }
    // The work stopped asking: the cursor goes back to the runner's own, even
    // with the pointer away from the stage.
    if (forced) {
      forced = '';
      renderer.setCursor('');
    }
    if (!hovering) {
      return;
    }
    renderer.setCursor(
      vm.clickableAt(
        vm.mouseX * stage.scale + stage.worldWidth / 2,
        -vm.mouseY * stage.scale + stage.worldHeight / 2,
      )
        ? 'pointer'
        : '',
    );
  };
}

/** Front-most entity under the pointer, tested against its own pixels. */
function pick(vm: Vm): Entity | null {
  return vm.entityAtPoint(
    vm.mouseX * stage.scale + stage.worldWidth / 2,
    -vm.mouseY * stage.scale + stage.worldHeight / 2,
  );
}

function makeQuestionField(view: HTMLElement, submit: (value: string) => void) {
  const wrap = document.createElement('form');
  wrap.className = 'tessvm-ask';
  wrap.hidden = true;
  const input = document.createElement('input');
  input.type = 'text';
  input.autocomplete = 'off';
  const button = document.createElement('button');
  button.type = 'submit';
  button.title = '확인';
  button.setAttribute('aria-label', '확인');
  // `images/stage/submit.svg` — the check entry draws on its submit button.
  button.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.237 8.354a1 1 0 0 1 1.526 ' +
    '1.292l-5.5 6.5a1 1 0 0 1-1.47.061l-3.5-3.5a1 1 0 0 1 1.414-1.414l2.732 2.731 4.798-5.67z"/></svg>';
  wrap.append(input, button);
  wrap.addEventListener('submit', (event) => {
    event.preventDefault();
    submit(input.value);
    input.value = '';
  });
  view.appendChild(wrap);
  return {
    show() {
      wrap.hidden = false;
      input.focus();
    },
    hide() {
      wrap.hidden = true;
      input.blur();
    },
  };
}

function makeStats(view: HTMLElement): HTMLElement {
  const element = document.createElement('div');
  element.className = 'tessvm-stats';
  view.appendChild(element);
  return element;
}

