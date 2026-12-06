/**
 * Debug panel UI for the player page, rendered with Preact and served by the server as `/debug-ui.js`.
 *
 * Sections:
 * 1. State: any change re-renders the whole panel (Preact patches only the DOM differences).
 * 2. Runner bridge: interaction with the runtime, e.g. the `window.Entry` object.
 * 3. Widgets: input, select, toggle and block tree elements.
 * 4. Tabs: run, data, object and error views.
 * 5. External API: `window.tess*` hooks called by the player page.
 */
// The url the player server serves preact at. TypeScript resolves a rooted
// specifier as a filesystem path, so it cannot find it; `h` and `render` are
// declared in globals.d.ts instead.
// @ts-ignore -- resolved by the browser, not by the type checker
import { h, render } from "/preact/preact.mjs";

const TABS = [
  { id: "run", label: "실행" },
  { id: "data", label: "자료" },
  { id: "objects", label: "오브젝트" },
  { id: "errors", label: "오류" },
];
const STATE_TEXT: Record<string, string> = { run: "실행 중", pause: "일시정지됨", stop: "멈춰 있음" };
/** The run button's label, which is also what pressing it does next. */
const RUN_TOGGLE_TEXT: Record<string, string> = {
  run: "일시정지", pause: "이어서 하기", stop: "시작하기",
};
const DEFAULT_SECTION_HEIGHT = 200;

// Dragged below this size the pane snaps shut to 0, and dragging out this far snaps it open again.
// The handle stays in place while collapsed so it can be dragged back.
const STICKY = 56;
const sticky = (size: number) => (size < STICKY ? 0 : size);

// ============================================================================
//  1. State
// ============================================================================
// The player page always renders the panel shell, so these lookups cannot miss.
const panel = document.getElementById("debug-panel")!;

let scheduled = false;

/**
 * Batches state changes into a single scheduled re-render.
 *
 * Uses `queueMicrotask` or `setTimeout` instead of `requestAnimationFrame` so updates continue
 * while the tab is hidden.
 *
 * @example
 * ```typescript
 * state.runState = 'pause';
 * schedule();
 * ```
 */
function schedule() {
  if (scheduled) return;
  scheduled = true;
  const draw = () => {
    scheduled = false;
    render(h(Panel, null), panel);
  };
  if (typeof queueMicrotask === "function") queueMicrotask(draw);
  else setTimeout(draw, 0);
}

const proxies = new WeakMap();

/**
 * Proxy wrapper that re-renders whenever a property of the object changes.
 *
 * @param target object to observe
 * @returns reactive proxy
 *
 * @example
 * ```typescript
 * const state = observable({ count: 0 });
 * state.count++; // calls schedule() automatically
 * ```
 */
function observable(target: any) {
  const cached = proxies.get(target);
  if (cached) return cached;
  const proxy = new Proxy(target, {
    get(object, key) {
      const value = Reflect.get(object, key);
      return value && typeof value === "object" ? observable(value) : value;
    },
    set(object, key, value) {
      if (Reflect.get(object, key) === value) return true;
      Reflect.set(object, key, value);
      schedule();
      return true;
    },
  });
  proxies.set(target, proxy);
  return proxy;
}

/** `abcdef` → `ab****`; same rule as tessvm's `maskedUserId`. */
function maskUserId(id: string): string {
  return id.slice(0, 2) + "*".repeat(Math.max(0, id.length - 2));
}

const state = observable({
  open: false,
  tab: "run",
  errors: [],
  runState: "",
  env: { boost: "", device: "", touch: "", userId: "", nickname: "", mask: "" },
  // Renderer the runner actually uses (run --boost); unlike emulated values, it cannot be changed.
  realBoost: null as boolean | null, // null when the runner does not switch renderers by boost
  scenes: [],
  currentId: "",
  currentName: "",
  variables: [],
  messages: [],
  functions: [],
  expanded: "", // key of the expanded list/function ('list:<id>' / 'func:<id>')
  editing: "", // key of the field being edited
  heights: {
    "run-control": DEFAULT_SECTION_HEIGHT,
    "data-vars": DEFAULT_SECTION_HEIGHT,
    "data-signals": DEFAULT_SECTION_HEIGHT,
    "objects-tree": DEFAULT_SECTION_HEIGHT,
    "objects-info": DEFAULT_SECTION_HEIGHT,
  },
  tick: 0, // counter forcing values read live from the runner to be re-read
  inspecting: false, // whether the pick tool is on; whatever is under the pointer gets picked
  pinned: false, // whether a press pinned the current pick
});

const touch = () => {
  state.tick += 1;
};

// Large data kept outside the reactive state.
let project: any = null;
const blockOwner = new Map<string, any>();
const blockById = new Map<string, any>();
const functionContentById = new Map<string, any>();
let currentThreads: any[] = [];
let highlighted: string[] = [];

// --- Panel open/close ---------------------------------------------------------
const syncPanelWidth = () => {
  const width = state.open ? panel.getBoundingClientRect().width : 0;
  document.documentElement.style.setProperty(
    "--debug-panel-width",
    width + "px",
  );
  window.tessLayoutCanvas();
};
const setOpen = (open: boolean, tab?: string) => {
  state.open = open;
  if (tab) state.tab = tab;
  panel.classList.toggle("open", open);
  panel.setAttribute("aria-hidden", open ? "false" : "true");
  syncPanelWidth();
};
const openPanel = (tab?: string) => {
  // Reopening a snapped-shut panel would show nothing, so the width is restored.
  if (panel.style.width === "0px") panel.style.width = "";
  setOpen(true, tab);
};
const closePanel = () => setOpen(false);

// ============================================================================
//  2. Runner attachment
// ============================================================================
// The panel talks to the runner only through one adapter. The default is the Entry runner
// (entryjs); tessvm installs its own adapter on `window.tessRuntime` before this module loads,
// so one panel drives both runners. Lookup happens on every call, so the runner may load late.
const engine = () => (window.Entry && Entry.engine) || null;

/** Everything the panel needs from a runtime. `entryRuntime` is the default. */
const entryRuntime = {
  /** `run` · `pause` · `stop`, or `""` while no runtime answers. */
  state(): string {
    const e = engine();
    if (!e || typeof e.isState !== "function") return "";
    for (const s of ["run", "pause", "stop"]) {
      try {
        if (e.isState(s)) return s;
      } catch (error) {
        /* check the next state */
      }
    }
    return "";
  },
  run() {
    const e = engine();
    if (!e) return;
    if (entryRuntime.state() === "pause") e.togglePause();
    else e.toggleRun();
  },
  pause() {
    engine()?.togglePause();
  },
  stop() {
    engine()?.toggleStop();
  },
  variable(id: string) {
    const box = (window.Entry && Entry.variableContainer) || null;
    return box && box.getVariable ? box.getVariable(id) : null;
  },
  list(id: string) {
    const box = (window.Entry && Entry.variableContainer) || null;
    return box && box.getList ? box.getList(id) : null;
  },
  sendSignal(id: string) {
    Entry.engine.fireEvent("when_message_cast", id);
  },
  /** `{ object, entity }` — the object as the project declares it, plus its live entity. */
  object(objectId: string) {
    const object =
      window.Entry && Entry.container && Entry.container.getObject
        ? Entry.container.getObject(objectId)
        : null;
    return object && object.entity ? { object, entity: object.entity } : null;
  },
  /**
   * Objects in the current scene only, front to back.
   *
   * `Entry.container.objects_` holds objects of **every scene**, and other scenes' objects stay in
   * place with `getVisible()` true. Scanning them all would pick off-screen backgrounds from other
   * scenes after a scene change.
   */
  /** entryjs exposes no per-point pixel test. `null` means "unknown", so picking falls back to bounding boxes. */
  hitTest(_entity: any, _x: number, _y: number): boolean | null {
    return null;
  },
  currentObjects(): any[] {
    const container = window.Entry && Entry.container;
    if (!container) return [];
    try {
      const current = container.getCurrentObjects?.();
      if (Array.isArray(current)) return current;
    } catch (error) {
      /* filtered below */
    }
    const all = Array.isArray(container.objects_) ? container.objects_ : [];
    const sceneId = window.Entry?.scene?.selectedScene?.id;
    if (!sceneId) return all;
    return all.filter(
      (object: any) => (object.scene?.id ?? object.scene) === sceneId,
    );
  },
  /**
   * Jumps to a scene and runs it, the same way entry's "start scene" block does
   * (`Entry.scene.selectScene` + `Entry.engine.fireEvent('when_scene_start')`).
   *
   * selectScene only swaps what the stage draws: without the event the scene's
   * "when scene starts" scripts never run, so the scene opens frozen. The engine
   * drops every event unless it is running, so it is started or resumed first.
   */
  goToScene(sceneId: string) {
    const scene = Entry.scene.getSceneById(sceneId);
    const runner = engine();
    if (!scene) return;
    Entry.scene.selectScene(scene);
    if (!runner) return;
    // Events are dropped while stopped or paused, so run the engine first
    if (entryRuntime.state() === "pause") runner.togglePause();
    else if (entryRuntime.state() !== "run") runner.toggleRun();
    runner.fireEvent("when_scene_start");
  },
  /** Ask the runtime to redraw after the panel changed something. */
  requestUpdate() {
    if (window.Entry) Entry.requestUpdate = true;
  },
  /**
   * Renderer the runtime actually draws with — WebGL or 2D. `null` from a
   * runtime where boost mode picks no renderer, and so has no current value
   * worth showing.
   */
  realBoost(): boolean | null {
    return Boolean(window.Entry && Entry.options && Entry.options.useWebGL);
  },
  // These condition blocks query the browser directly, so func is wrapped to return the value chosen
  // in the panel. `env` is the panel's own object, so the wrapper always reads the current choice.
  patchEnvironment(env: {
    boost: string;
    device: string;
    touch: string;
    userId: string;
    nickname: string;
    mask: string;
  }) {
    const blocks = window.Entry && Entry.block;
    if (!blocks) return;
    const wrap = (type: string, forced: (args: any[]) => any) => {
      const spec = blocks[type];
      if (!spec || typeof spec.func !== "function" || spec.tessWrapped) return;
      const original = spec.func;
      spec.func = function (this: any, ...args: any[]) {
        const value = forced(args);
        return value === null ? original.apply(this, args) : value;
      };
      spec.tessWrapped = true;
    };
    wrap("is_boost_mode", () => choice(env.boost));
    wrap("is_touch_supported", () => choice(env.touch));
    wrap("is_current_device_type", (args) => {
      if (env.device === "") return null;
      try {
        return args[1].getField("DEVICE", args[1]) === env.device;
      } catch (e) {
        return null;
      }
    });
    // Entry reads `window.user` directly, so it is intercepted only when the panel has a value set.
    wrap("get_user_name", () => {
      if (env.userId === "") return null;
      return env.mask === "false" ? env.userId : maskUserId(env.userId);
    });
    wrap("get_nickname", () => (env.nickname === "" ? null : env.nickname));
  },
  /** Logical size of the Entry stage; coordinates always use this grid regardless of on-screen scaling. */
  stageSize() {
    return { width: 480, height: 270 };
  },
  stageCanvas: () => entryStageCanvas(),
  layoutCanvas: () => entryLayoutCanvas(),
  refreshRect: () => refreshBoundRect(),
};

export type DebugRuntime = typeof entryRuntime;

const rt = (): DebugRuntime => window.tessRuntime ?? entryRuntime;

/** All runner calls leave the panel through here, so the panel must survive their exceptions. */
const guard = <T,>(what: string, fallback: T, action: () => T): T => {
  try {
    return action();
  } catch (error) {
    failed(what, error);
    return fallback;
  }
};

const engineState = () => {
  try {
    return rt().state();
  } catch (error) {
    return "";
  }
};

const failed = (what: string, error: any) => window.tessReportError(what, error);

const control = (action: () => void) => {
  guard("실행 제어", undefined, action);
  state.runState = engineState();
  setTimeout(() => {
    state.runState = engineState();
  }, 60);
};
const doRun = () => control(() => rt().run());
const doPause = () => control(() => rt().pause());
const doStop = () => control(() => rt().stop());
/** One button both starts and holds: what it does next depends on the state. */
const doRunToggle = () => (engineState() === "run" ? doPause() : doRun());

// --- Environment emulation ------------------------------------------------------
const choice = (value: any) => (value === "" ? null : value === "true");

/** Renderer entry actually runs on; what the "real value" option resolves to for boost mode. */
const realBoostLabel = () => (state.realBoost ? "켜짐 (WebGL)" : "꺼짐 (2D)");

window.tessPatchEnvironmentBlocks = function patchEnvironmentBlocks() {
  state.realBoost = guard("실행 환경 읽기", null, () => rt().realBoost());
  guard("실행 환경 흉내내기", undefined, () => rt().patchEnvironment(state.env));
};

// --- Data -----------------------------------------------------------------------
const preview = (value: any) => {
  if (value === null || value === undefined) return "(없음)";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 80 ? text.slice(0, 80) + "…" : text;
};

const liveVariable = (id: string) => {
  try {
    return rt().variable(id);
  } catch (e) {
    return null;
  }
};
const liveList = (id: string) => {
  try {
    return rt().list(id);
  } catch (e) {
    return null;
  }
};

/**
 * Returns the items of an Entry list object in raw array form (`[{ data }]`).
 * Before running, the initial values from `project.json` are used.
 *
 * @param entry list variable info
 * @returns array of list items
 *
 * @example
 * ```typescript
 * const items = listArray(myList);
 * ```
 */
const listArray = (entry: any) => {
  const list = liveList(entry.id);
  try {
    if (list && typeof list.getArray === "function") return list.getArray();
  } catch (error) {
    /* shows initial values when the runner cannot be read */
  }
  return entry.array || [];
};

/**
 * Returns the current raw value of a variable; before running, the initial value from `project.json`.
 *
 * @param entry variable info
 * @returns variable value
 *
 * @example
 * ```typescript
 * const value = rawValue(myVar);
 * ```
 */
const rawValue = (entry: any) => {
  const variable = liveVariable(entry.id);
  try {
    if (variable && typeof variable.getValue === "function")
      return variable.getValue();
  } catch (error) {
    /* initial value used below */
  }
  return entry.value;
};

const liveValue = (entry: any) => {
  if (entry.variableType === "list") {
    const array = listArray(entry);
    return (
      "[" +
      array.length +
      "개] " +
      preview(array.map((item: any) => item && item.data))
    );
  }
  return preview(rawValue(entry));
};

/** Entry variables hold numbers or text; numeric input is stored as a number so calculation blocks work. */
const coerce = (text: string) => {
  const trimmed = String(text).trim();
  if (trimmed === "" || !Number.isFinite(Number(trimmed))) return text;
  return Number(trimmed);
};

const setVariable = (id: string, text: string) => {
  try {
    const variable = liveVariable(id);
    if (variable && typeof variable.setValue === "function")
      variable.setValue(coerce(text));
  } catch (error) {
    failed("변수 값 바꾸기", error);
  }
  touch();
};

const setListItem = (id: string, index: number, text: string) => {
  try {
    const list = liveList(id);
    // The Entry list API is 1-based.
    if (list && typeof list.replaceValue === "function")
      list.replaceValue(index + 1, coerce(text));
  } catch (error) {
    failed("리스트 항목 바꾸기", error);
  }
  touch();
};

const addListItem = (id: string) => {
  try {
    const list = liveList(id);
    if (list && typeof list.appendValue === "function") list.appendValue("");
  } catch (error) {
    failed("리스트 항목 넣기", error);
  }
  touch();
};

const removeListItem = (id: string, index: number) => {
  try {
    const list = liveList(id);
    if (list && typeof list.deleteValue === "function")
      list.deleteValue(index + 1);
  } catch (error) {
    failed("리스트 항목 지우기", error);
  }
  touch();
};

/** Whether the value is shown on stage; variables and lists share the API. */
const liveEntryOf = (entry: any) =>
  entry.variableType === "list" ? liveList(entry.id) : liveVariable(entry.id);

const entryVisible = (entry: any) => {
  const live = liveEntryOf(entry);
  try {
    if (live && typeof live.isVisible === "function") return live.isVisible();
  } catch (error) {
    /* uses the declared value when no runner exists yet */
  }
  return Boolean(entry.visible);
};

const setEntryVisible = (entry: any, visible: boolean) => {
  const live = liveEntryOf(entry);
  try {
    if (live && typeof live.setVisible === "function")
      live.setVisible(Boolean(visible));
  } catch (error) {
    failed("변수 보이기 바꾸기", error);
  }
  touch();
};

const sendSignal = (id: string) => {
  guard("신호 보내기", undefined, () => rt().sendSignal(id));
};

/** Reads name, argument count and kinds from a function's head chain. */
const describeFunction = (fn: any) => {
  let name = fn.id;
  let params = 0;
  let kind = "일반 함수";
  try {
    const create = JSON.parse(fn.content || "[]")[0][0];
    if (create && create.type === "function_create_value") kind = "값 함수";
    let node = create && create.params && create.params[0];
    const labels = [];
    while (node && typeof node === "object") {
      if (node.type === "function_field_label")
        labels.push(String(node.params[0] ?? ""));
      else if (
        node.type === "function_field_string" ||
        node.type === "function_field_boolean"
      )
        params += 1;
      else break;
      node = node.params[1];
    }
    if (labels.length) name = labels.join(" … ");
  } catch (error) {
    /* shows the id when unreadable */
  }
  return { id: fn.id, name, params, kind };
};

// --- Objects --------------------------------------------------------------------
const liveEntity = (objectId: string) => {
  try {
    return rt().object(objectId);
  } catch (error) {
    return null;
  }
};

const round = (value: any) =>
  typeof value === "number" ? Math.round(value * 100) / 100 : value;
const call = (target: any, name: string, fallback: any) => {
  try {
    return target && typeof target[name] === "function"
      ? round(target[name]())
      : fallback;
  } catch (error) {
    return fallback;
  }
};

const setEntityNumber = (name: string) => (objectId: string, text: string) => {
  const live = liveEntity(objectId);
  const value = Number(String(text).trim());
  if (!live || !Number.isFinite(value)) {
    touch();
    return;
  }
  try {
    if (typeof live.entity[name] === "function") live.entity[name](value);
    rt().requestUpdate();
  } catch (error) {
    failed("오브젝트 값 바꾸기", error);
  }
  touch();
};

// Object info fields. Numeric fields are editable on click, like the Entry editor's fields.
const ENTITY_FIELDS = [
  {
    key: "x",
    label: "x 좌표",
    get: (e: any) => call(e, "getX", 0),
    set: setEntityNumber("setX"),
  },
  {
    key: "y",
    label: "y 좌표",
    get: (e: any) => call(e, "getY", 0),
    set: setEntityNumber("setY"),
  },
  {
    key: "size",
    label: "크기",
    get: (e: any) => call(e, "getSize", 100),
    set: setEntityNumber("setSize"),
  },
  {
    key: "direction",
    label: "방향",
    get: (e: any) => call(e, "getRotation", 0),
    set: setEntityNumber("setRotation"),
  },
  {
    key: "way",
    label: "이동 방향",
    get: (e: any) => call(e, "getDirection", 90),
    set: setEntityNumber("setDirection"),
  },
  { key: "scaleX", label: "가로 배율", get: (e: any) => call(e, "getScaleX", 1) },
  { key: "scaleY", label: "세로 배율", get: (e: any) => call(e, "getScaleY", 1) },
];

const pictureInfo = (live: any) => {
  const pictures = (live.object && live.object.pictures) || [];
  const current = live.entity.picture;
  if (!current) return { name: "(없음)", index: "-" };
  const at = pictures.findIndex((picture: any) => picture.id === current.id);
  return {
    name: current.name || current.id,
    index: at < 0 ? "-" : String(at + 1) + " / " + pictures.length,
  };
};

const setPicture = (objectId: string, pictureId: any) => {
  const live = liveEntity(objectId);
  try {
    // Same path as Entry's "switch costume" (entryjs block_looks.js).
    const picture =
      live && live.object.getPicture ? live.object.getPicture(pictureId) : null;
    if (picture) live!.entity.setImage(picture);
    rt().requestUpdate();
  } catch (error) {
    failed("모양 바꾸기", error);
  }
  touch();
};

const setRotateMethod = (objectId: string, method: any) => {
  const live = liveEntity(objectId);
  try {
    if (live && typeof live.object.setRotateMethod === "function")
      live.object.setRotateMethod(method);
    rt().requestUpdate();
  } catch (error) {
    failed("회전 방식 바꾸기", error);
  }
  touch();
};

const setEntityVisible = (objectId: string, visible: boolean) => {
  const live = liveEntity(objectId);
  try {
    if (live && typeof live.entity.setVisible === "function")
      live.entity.setVisible(Boolean(visible));
    rt().requestUpdate();
  } catch (error) {
    failed("보이기 바꾸기", error);
  }
  touch();
};

const setEntityText = (objectId: string, text: string) => {
  const live = liveEntity(objectId);
  try {
    if (live && typeof live.entity.setText === "function")
      live.entity.setText(String(text));
    rt().requestUpdate();
  } catch (error) {
    failed("글 내용 바꾸기", error);
  }
  touch();
};

const ROTATE_METHODS = [
  { value: "free", label: "자유 회전" },
  { value: "vertical", label: "좌우 회전" },
  { value: "none", label: "회전 안 함" },
];

const showObject = (object: any) => {
  state.currentId = object.id;
  state.currentName = object.name;
  try {
    currentThreads = JSON.parse(object.script);
  } catch (error) {
    currentThreads = [];
  }
  touch();
};

/** Switches to the scene and runs it (runner-specific work lives in the adapter). */
const goToScene = (sceneId: string) => {
  guard("장면 바로가기", undefined, () => rt().goToScene(sceneId));
  state.runState = engineState();
  touch();
};

/** Clicking a name expands or collapses it; clicking the same one again collapses it. */
const toggleExpanded = (key: string) => {
  state.expanded = state.expanded === key ? "" : key;
};

// ============================================================================
//  3. Widgets
// ============================================================================

/**
 * Input field whose value is edited on click.
 *
 * @param key unique key of the item being edited
 * @param value current value to show
 * @param commit called when input completes
 * @returns Preact VNode
 *
 * @example
 * ```tsx
 * {editable('var_1', 10, (newVal) => setVariable('var_1', newVal))}
 * ```
 */
function editable(key: string, value: any, commit: any) {
  if (state.editing !== key) {
    const text = preview(value);
    return h(
      "button",
      {
        type: "button",
        title: "눌러서 고치기",
        class: "val debug-edit" + (text === "" ? " empty" : ""),
        onClick: () => {
          state.editing = key;
        },
        // Empty values get a placeholder so they remain clickable.
      },
      text === "" ? "(빈 값)" : text,
    );
  }

  // Enter removes the input and fires blur as well, so the value is committed once.
  let settled = false;
  const done = (event: any) => {
    if (settled) return;
    settled = true;
    state.editing = "";
    commit(event.target.value);
  };
  return h("input", {
    class: "val debug-edit-input",
    type: "text",
    value: String(value ?? ""),
    // Focus the newly shown input.
    ref: (node: any) => {
      if (!node || node.dataset.ready) return;
      node.dataset.ready = "1";
      node.value = String(value ?? "");
      node.focus();
      node.select();
    },
    onBlur: done,
    onKeyDown: (event: any) => {
      if (event.key === "Enter") done(event);
      if (event.key === "Escape") {
        settled = true;
        state.editing = "";
      }
    },
  });
}

/**
 * Dropdown for choosing a value from the given options.
 *
 * @param options available options (`{ label, value }`)
 * @param value currently selected value
 * @param commit called when the value changes
 * @returns Preact VNode
 *
 * @example
 * ```tsx
 * {chooser([{label:'켜기', value:'on'}], 'on', (val) => console.log(val))}
 * ```
 */
function chooser(options: any, value: any, commit: any) {
  return h(
    "select",
    {
      class: "val debug-select",
      value: String(value),
      onChange: (event: any) => commit(event.target.value),
    },
    options.map((option: any) =>
      h(
        "option",
        {
          key: option.value,
          value: option.value,
          selected: option.value === String(value),
        },
        option.label,
      ),
    ),
  );
}

/**
 * Toggle button switching between on and off.
 *
 * @param on current state
 * @param commit called with the new state on click
 * @param labels texts for on and off: `[onLabel, offLabel]`
 * @returns Preact VNode
 *
 * @example
 * ```tsx
 * {toggle(true, (val) => console.log(val), ['보이기', '숨기기'])}
 * ```
 */
function toggle(on: boolean, commit: any, labels: any) {
  return h(
    "button",
    {
      type: "button",
      class: "val debug-toggle" + (on ? " on" : ""),
      onClick: () => commit(!on),
    },
    on ? labels[0] : labels[1],
  );
}

// --- Block tree -----------------------------------------------------------------
const blockLabel = (block: any) => {
  const params = (block.params || [])
    .filter((p: any) => p !== null && p !== undefined && typeof p !== "object")
    .map((p: any) => JSON.stringify(p));
  return block.type + (params.length ? " (" + params.join(", ") + ")" : "");
};

const blockClass = (block: any) => {
  const at = highlighted.indexOf(block.id);
  if (at === 0) return "block-highlight";
  return at > 0 ? "block-highlight-child" : "";
};

function blockNode(block: any) {
  return h(
    "li",
    { key: block.id, "data-block-id": block.id, class: blockClass(block) },
    [
      h("span", { class: "block-type" }, blockLabel(block)),
      ...(block.params || [])
        .filter((param: any) => param && typeof param === "object" && param.type)
        .map((param: any, i: number) =>
          h("ul", { key: "p" + i, class: "block-param" }, blockNode(param)),
        ),
      ...(block.statements || [])
        .filter((branch: any) => Array.isArray(branch) && branch.length > 0)
        .map((branch: any, i: number) =>
          h("ul", { key: "s" + i, class: "block-body" }, branch.map(blockNode)),
        ),
    ],
  );
}

// --- Sections (vertical resize, snapping) ----------------------------------------
const startVerticalResize = (event: any, id: string) => {
  const section = event.currentTarget.closest(".debug-section");
  const startY = event.clientY;
  const startHeight = section.getBoundingClientRect().height;
  event.preventDefault();
  document.body.style.userSelect = "none";

  const move = (e: any) => {
    state.heights[id] = sticky(startHeight + (e.clientY - startY));
  };
  const up = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    document.body.style.userSelect = "";
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
};

/**
 * Renders the sections, adding a height handle below every section except the last.
 *
 * @param list section data
 * @returns array of Preact VNodes
 *
 * @example
 * ```tsx
 * {sections([{ id: 'sec1', title: '섹션 1', body: h('div') }])}
 * ```
 */
function sections(list: any) {
  return list.map((section: any, index: number) => {
    const last = index === list.length - 1;
    const height = state.heights[section.id] ?? DEFAULT_SECTION_HEIGHT;
    let name = "debug-section";
    if (last) name += " debug-section-last";
    else if (height === 0) name += " collapsed";

    return h(
      "section",
      {
        key: section.id,
        class: name,
        style: last ? "" : "height:" + height + "px",
      },
      [
        h("h3", null, section.title),
        h("div", { class: "debug-section-body" }, section.body),
        last
          ? null
          : h("div", {
              class: "debug-vresize",
              title: "드래그해서 높이 조절 (끝까지 줄이면 접힙니다)",
              onMouseDown: (e: any) => startVerticalResize(e, section.id),
            }),
      ],
    );
  });
}

const empty = (text: string) => h("p", { class: "debug-empty" }, text);
const emptyRow = (text: string) =>
  h("li", { key: "empty", class: "debug-empty" }, text);

// ============================================================================
//  4. Tabs
// ============================================================================
function RunTab() {
  const field = (id: string, label: string, value: any, options: any) =>
    h("div", { class: "debug-field" }, [
      h("label", { for: id }, label),
      h(
        "select",
        {
          id,
          value,
          onChange: (event: any) => {
            state.env[id.replace("env-", "")] = event.target.value;
            // Entry's wrapped blocks read this value live, but runners that take the value directly (tessvm)
            // must be given it on every change.
            window.tessPatchEnvironmentBlocks();
          },
        },
        options.map(([v, text]: [string, string]) =>
          h("option", { key: v, value: v, selected: v === value }, text),
        ),
      ),
    ]);

  /** Free-text field rather than a choice, for open-ended values such as id or nickname. */
  const textField = (id: string, label: string, value: string, placeholder: string) =>
    h("div", { class: "debug-field" }, [
      h("label", { for: id }, label),
      h("input", {
        id,
        type: "text",
        class: "debug-field-input",
        value,
        placeholder,
        onInput: (event: any) => {
          state.env[id.replace("env-", "")] = event.target.value;
          window.tessPatchEnvironmentBlocks();
        },
      }),
    ]);

  return sections([
    {
      id: "run-control",
      title: "실행 제어",
      body: [
        h(
          "p",
          {
            class:
              "debug-run-state" +
              (state.runState ? " state-" + state.runState : ""),
          },
          [
            h("span", { class: "dot" }),
            STATE_TEXT[state.runState] || "실행기를 기다리는 중…",
          ],
        ),
        h("div", { class: "debug-run-buttons" }, [
          h(
            "button",
            {
              type: "button",
              id: "run-btn",
              onClick: doRunToggle,
              disabled: !state.runState,
            },
            RUN_TOGGLE_TEXT[state.runState] || RUN_TOGGLE_TEXT.stop,
          ),
          h(
            "button",
            {
              type: "button",
              id: "stop-btn",
              onClick: doStop,
              disabled: !state.runState || state.runState === "stop",
            },
            "정지하기",
          ),
        ]),
        h("p", { class: "debug-note" }, [
          "정지한 뒤에도 ",
          h("b", null, "시작하기"),
          " 로 처음부터 다시 실행할 수 있습니다.",
        ]),
        h(
          "p",
          {
            class:
              "debug-note debug-pick-hint" + (state.inspecting ? " active" : ""),
            id: "pick-hint",
          },
          state.inspecting
            ? state.pinned
              ? "골라 둔 오브젝트에 붙박여 있습니다. 실행 화면을 한 번 더 누르면 풀립니다."
              : "실행 화면에 마우스를 대면 그 오브젝트가 열립니다. 누르면 거기에 붙박습니다."
            : "패널 머리의 고르기 단추를 켜면, 실행 화면에서 마우스를 댄 오브젝트가 오브젝트 탭에 바로 열립니다.",
        ),
      ],
    },
    {
      id: "run-env",
      title: "실행 환경 흉내내기",
      body: [
        field("env-boost", "부스트 모드", state.env.boost, [
          ["", "실제 값 그대로"],
          ["true", "켜짐 (참)"],
          ["false", "꺼짐 (거짓)"],
        ]),
        // The current value is shown only for runners whose renderer depends on boost. tessvm always uses
        // WebGL, so there is no on/off state to show.
        state.realBoost === null
          ? h(
              "p",
              { class: "debug-note" },
              "이 실행기는 부스트 모드와 상관없이 늘 WebGL 로 그립니다. 위에서 고른 값은" +
                " '부스트 모드인가?' 블록이 돌려주는 값만 바꿉니다.",
            )
          : h("p", { class: "debug-note" }, [
              "지금 실행기는 부스트 모드 " + realBoostLabel() + " 입니다 (",
              h("code", null, "run --boost"),
              " 로 정합니다). 위에서 고른 값은 '부스트 모드인가?' 블록이 돌려주는 값만 바꾸고," +
                " 실제로 쓰는 렌더러는 그대로입니다.",
            ]),
        field("env-device", "기기 종류", state.env.device, [
          ["", "실제 값 그대로"],
          ["desktop", "컴퓨터"],
          ["tablet", "태블릿"],
          ["mobile", "스마트폰"],
        ]),
        field("env-touch", "터치 지원", state.env.touch, [
          ["", "실제 값 그대로"],
          ["true", "지원함 (참)"],
          ["false", "지원 안 함 (거짓)"],
        ]),
        textField("env-userId", "아이디", state.env.userId, "실제 값 그대로"),
        textField("env-nickname", "닉네임", state.env.nickname, "실제 값 그대로"),
        field("env-mask", "아이디 가리기", state.env.mask, [
          ["", "실제 값 그대로"],
          ["true", "가림 (ab****)"],
          ["false", "그대로 보임"],
        ]),
        h(
          "p",
          { class: "debug-note" },
          "'아이디'·'닉네임' 블록이 돌려주는 값입니다. 비워 두면 실행기가 들고 있는 값을" +
            " 그대로 쓰고, 로그인하지 않았으면 둘 다 guest 입니다. 가리기는 아이디의 앞" +
            " 두 글자만 남깁니다 — 닉네임은 가리지 않습니다.",
        ),
      ],
    },
  ]);
}

/** Whether the value is shown on stage (same as Entry's "show/hide variable"). */
const visibleToggle = (entry: any) =>
  toggle(
    entryVisible(entry.source),
    (next: any) => setEntryVisible(entry.source, next),
    ["보임", "숨김"],
  );

const expandClass = (key: string) =>
  "key debug-expand" + (state.expanded === key ? " open" : "");

function variableRow(entry: any) {
  return h("li", { key: entry.id }, [
    h("span", { class: "key" }, entry.name),
    " ",
    h("span", { class: "tag" }, entry.scope + " · " + entry.kind),
    " ",
    editable("var:" + entry.id, rawValue(entry.source), (text: string) =>
      setVariable(entry.id, text),
    ),
    " ",
    visibleToggle(entry),
  ]);
}

function listRow(entry: any) {
  const key = "list:" + entry.id;
  return h("li", { key: entry.id, class: "debug-list-head" }, [
    h(
      "button",
      {
        type: "button",
        class: expandClass(key),
        onClick: () => toggleExpanded(key),
      },
      entry.name,
    ),
    " ",
    h("span", { class: "tag" }, entry.scope + " · " + entry.kind),
    " ",
    h("span", { class: "val" }, liveValue(entry.source)),
    " ",
    visibleToggle(entry),
  ]);
}

/** Expanded list items, rendered on the next row rather than the name row. */
function listItemsRow(entry: any) {
  const key = "list:" + entry.id;
  const array = listArray(entry.source);
  return h(
    "li",
    { key: entry.id + ":items", class: "debug-items-row" },
    h("div", { class: "debug-list-items" }, [
      h(
        "button",
        {
          type: "button",
          class: "debug-mini-btn debug-add-btn",
          onClick: () => addListItem(entry.id),
        },
        "항목 추가",
      ),
      array.length === 0
        ? h("p", { class: "debug-empty" }, "비어 있습니다.")
        : h(
            "ol",
            { class: "debug-list-ol" },
            array.map((item: any, index: number) =>
              h("li", { key: index }, [
                h("span", { class: "debug-list-index" }, index + 1),
                editable(key + ":" + index, (array[index] || {}).data, (text: string) =>
                  setListItem(entry.id, index, text),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "debug-mini-btn",
                    title: "이 항목 지우기",
                    onClick: () => removeListItem(entry.id, index),
                  },
                  "−",
                ),
              ]),
            ),
          ),
    ]),
  );
}

function functionRow(fn: any) {
  const key = "func:" + fn.id;
  return h("li", { key: fn.id, class: "debug-list-head" }, [
    h(
      "button",
      {
        type: "button",
        class: expandClass(key),
        onClick: () => toggleExpanded(key),
      },
      fn.name,
    ),
    " ",
    h("span", { class: "tag" }, fn.params + "개 인자"),
    " ",
    h("span", { class: "val" }, fn.kind),
  ]);
}

function functionCodeRow(fn: any) {
  const content = functionContentById.get(fn.id);
  return h(
    "li",
    { key: fn.id + ":code", class: "debug-items-row" },
    h(
      "div",
      { class: "debug-list-items debug-func-code" },
      !content || content.length === 0
        ? h("p", { class: "debug-empty" }, "블록을 읽지 못했습니다.")
        : h("ul", null, content.map(blockNode)),
    ),
  );
}

function DataTab() {
  const varRows = [];
  if (state.variables.length === 0)
    varRows.push(emptyRow("변수나 리스트가 없습니다."));
  else {
    for (const entry of state.variables) {
      if (entry.source.variableType !== "list") {
        varRows.push(variableRow(entry));
        continue;
      }
      varRows.push(listRow(entry));
      if (state.expanded === "list:" + entry.id)
        varRows.push(listItemsRow(entry));
    }
  }

  const fnRows = [];
  if (state.functions.length === 0) fnRows.push(emptyRow("함수가 없습니다."));
  else {
    for (const fn of state.functions) {
      fnRows.push(functionRow(fn));
      if (state.expanded === "func:" + fn.id) fnRows.push(functionCodeRow(fn));
    }
  }

  return sections([
    {
      id: "data-vars",
      title: "변수 · 리스트",
      body: h(
        "div",
        { id: "var-list" },
        h("ul", { class: "debug-rows" }, varRows),
      ),
    },
    {
      id: "data-signals",
      title: "신호",
      body: h(
        "div",
        { id: "signal-list" },
        state.messages.length === 0
          ? empty("신호가 없습니다.")
          : h(
              "ul",
              { class: "debug-rows" },
              state.messages.map((message: any) =>
                h("li", { key: message.id }, [
                  h("span", { class: "key" }, message.name),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "debug-send-btn",
                      onClick: () => sendSignal(message.id),
                    },
                    "보내기",
                  ),
                ]),
              ),
            ),
      ),
    },
    {
      id: "data-functions",
      title: "함수",
      body: h(
        "div",
        { id: "function-list" },
        h("ul", { class: "debug-rows" }, fnRows),
      ),
    },
  ]);
}

/** Runner-side counterpart of the selected object. */
const currentLive = () =>
  state.currentId ? liveEntity(state.currentId) : null;

function objectInfoRows() {
  const live = currentLive();
  const infoRow = (label: string, body: any) =>
    h("li", { key: label }, [h("span", { class: "key" }, label), " ", body]);

  if (!live) {
    return [
      infoRow(
        "",
        h(
          "span",
          { class: "debug-empty" },
          state.currentId
            ? "실행기가 이 오브젝트를 아직 만들지 않았습니다. 한 번 실행해 보세요."
            : "위 목록에서 오브젝트를 고르세요.",
        ),
      ),
    ];
  }

  // Text boxes are identified by object type; some runners keep `entity.text` as an empty string on
  // non-text objects.
  const isText = live.object && live.object.objectType
    ? live.object.objectType === "textBox"
    : live.entity.text !== undefined;
  const rows = [];
  for (const field of ENTITY_FIELDS) {
    const value = field.get(live.entity);
    rows.push(
      infoRow(
        field.label,
        field.set
          ? editable("entity:" + field.key, value, (text: string) =>
              field.set(state.currentId, text),
            )
          : h("span", { class: "val" }, String(value)),
      ),
    );
  }

  if (!isText) {
    const pictures = ((live.object && live.object.pictures) || []).map((p: any) => ({
      value: p.id,
      label: p.name || p.id,
    }));
    rows.push(
      infoRow(
        "모양",
        chooser(
          pictures,
          live.entity.picture ? live.entity.picture.id : "",
          (id: string) => setPicture(state.currentId, id),
        ),
      ),
    );
    rows.push(
      infoRow(
        "모양 번호",
        h("span", { class: "val" }, pictureInfo(live).index),
      ),
    );
  }

  rows.push(
    infoRow(
      "보이기",
      toggle(
        call(live.entity, "getVisible", true),
        (next: any) => setEntityVisible(state.currentId, next),
        ["보임", "숨김"],
      ),
    ),
  );

  if (!isText) {
    rows.push(
      infoRow(
        "회전 방식",
        chooser(
          ROTATE_METHODS,
          (live.object && live.object.rotateMethod) || "free",
          (method: any) => setRotateMethod(state.currentId, method),
        ),
      ),
    );
  } else {
    // Text box contents are edited here too.
    rows.push(
      infoRow(
        "글 내용",
        editable("entity:text", live.entity.text, (text: string) =>
          setEntityText(state.currentId, text),
        ),
      ),
    );
  }
  return rows;
}

function ObjectsTab() {
  const suffix = state.currentName ? "— " + state.currentName : "";
  return sections([
    {
      id: "objects-tree",
      title: "장면 · 오브젝트",
      body: h(
        "div",
        { id: "scene-tree" },
        state.scenes.length === 0
          ? empty("불러오는 중…")
          : state.scenes.map((scene: any) =>
              h("div", { key: scene.id }, [
                h("div", { class: "debug-scene-title" }, [
                  h("span", null, scene.name),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "debug-mini-btn debug-scene-go",
                      "data-scene-id": scene.id,
                      title: "이 장면으로 넘어가서 바로 실행하기",
                      onClick: () => goToScene(scene.id),
                    },
                    "바로가기",
                  ),
                ]),
                h(
                  "ul",
                  { class: "debug-object-list" },
                  scene.objects.length === 0
                    ? h("li", { class: "debug-empty" }, "(오브젝트 없음)")
                    : scene.objects.map((object: any) =>
                        h(
                          "li",
                          { key: object.id },
                          h(
                            "button",
                            {
                              type: "button",
                              class:
                                "debug-object-btn" +
                                (state.currentId === object.id
                                  ? " active"
                                  : ""),
                              "data-object-id": object.id,
                              onClick: () => showObject(object),
                            },
                            object.name,
                          ),
                        ),
                      ),
                ),
              ]),
            ),
      ),
    },
    {
      id: "objects-info",
      title: ["오브젝트 정보 ", h("span", { id: "object-info-name" }, suffix)],
      body: h(
        "div",
        { id: "object-info" },
        h("ul", { class: "debug-rows" }, objectInfoRows()),
      ),
    },
    {
      id: "objects-blocks",
      title: ["컴파일된 블록 ", h("span", { id: "block-object-name" }, suffix)],
      body: h("div", { id: "block-tree" }, blockTree()),
    },
  ]);
}

function blockTree() {
  if (!state.currentId) return empty("위 목록에서 오브젝트를 고르세요.");
  if (currentThreads.length === 0)
    return empty("이 오브젝트에는 블록이 없습니다.");
  return currentThreads.map((thread, index) =>
    h("div", { key: index, class: "debug-thread" }, [
      h("div", { class: "debug-thread-label" }, "스크립트 " + (index + 1)),
      h("ul", null, thread.map(blockNode)),
    ]),
  );
}

function ErrorsTab() {
  return sections([
    {
      id: "errors-log",
      title: "오류 로그",
      body: h(
        "div",
        { id: "error-log" },
        state.errors.length === 0
          ? empty(
              "아직 오류가 없습니다. entryjs 가 실행 중 panic 을 내면 여기와 이 서버를 띄운 터미널에 같이 찍힙니다.",
            )
          : state.errors.map((error: any, index: number) =>
              h(
                "details",
                {
                  key: error.key,
                  class: "error-item",
                  open: index < 3,
                },
                [
                  h(
                    "summary",
                    null,
                    "[" + error.at + "] " + error.kind + ": " + error.message,
                  ),
                  error.stack ? h("pre", null, error.stack) : null,
                ],
              ),
            ),
      ),
    },
  ]);
}

const TAB_BODY: Record<string, () => any> = {
  run: RunTab,
  data: DataTab,
  objects: ObjectsTab,
  errors: ErrorsTab,
};

// --- Panel width (snapping) -----------------------------------------------------
const startHorizontalResize = (event: any) => {
  event.preventDefault();
  document.body.style.userSelect = "none";
  const move = (e: any) => {
    const max = Math.max(STICKY, window.innerWidth - 240);
    const width = sticky(Math.min(window.innerWidth - e.clientX, max));
    panel.style.width = width + "px";
    panel.classList.toggle("collapsed", width === 0);
    syncPanelWidth();
  };
  const up = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    document.body.style.userSelect = "";
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
};

// --- Whole panel ----------------------------------------------------------------
function Panel() {
  return [
    h("div", {
      id: "debug-resize-handle",
      title: "드래그해서 크기 조절 (끝까지 줄이면 접힙니다)",
      onMouseDown: startHorizontalResize,
    }),
    h("div", { class: "debug-header" }, [
      h("h2", null, "디버그"),
      h(
        "button",
        {
          id: "inspect-btn",
          type: "button",
          class: "debug-inspect" + (state.inspecting ? " active" : ""),
          "aria-pressed": state.inspecting ? "true" : "false",
          "aria-label": "무대에서 오브젝트 고르기",
          title:
            "무대에서 오브젝트 고르기 — 마우스를 댄 것이 열리고, 누르면 거기에 붙박습니다",
          onClick: toggleInspect,
        },
        inspectIcon(),
      ),
      h(
        "button",
        {
          id: "debug-close",
          type: "button",
          "aria-label": "닫기",
          onClick: closePanel,
        },
        "×",
      ),
    ]),
    h(
      "div",
      { class: "debug-tabs", role: "tablist" },
      TABS.map((tab) =>
        h(
          "button",
          {
            key: tab.id,
            type: "button",
            role: "tab",
            class: "debug-tab",
            "data-tab": tab.id,
            "aria-controls": "tab-" + tab.id,
            "aria-selected": state.tab === tab.id ? "true" : "false",
            onClick: () => {
              state.tab = tab.id;
            },
          },
          [
            tab.label,
            tab.id === "errors"
              ? h(
                  "span",
                  {
                    id: "error-count",
                    class: "badge",
                    hidden: state.errors.length === 0,
                  },
                  state.errors.length,
                )
              : null,
          ],
        ),
      ),
    ),
    // Hidden tabs are not rendered; some works have block trees with tens of thousands of blocks.
    ...TABS.map((tab) =>
      h(
        "div",
        {
          key: tab.id,
          class: "debug-panelbody",
          id: "tab-" + tab.id,
          role: "tabpanel",
          hidden: state.tab !== tab.id,
        },
        state.tab === tab.id ? h(TAB_BODY[tab.id], null) : null,
      ),
    ),
  ];
}

render(h(Panel, null), panel);

// ============================================================================
//  5. External hooks
// ============================================================================
const toggleBtn = document.getElementById("debug-toggle")!;
const badge = document.getElementById("debug-badge")!;
toggleBtn.addEventListener("click", () =>
  state.open ? closePanel() : openPanel(),
);

window.tessDebugSink((item) => {
  state.errors.unshift({
    key: item.time + "-" + state.errors.length,
    at: new Date(item.time).toLocaleTimeString("ko-KR", { hour12: false }),
    kind: item.kind,
    message: item.message,
    stack: item.stack,
  });
  badge.hidden = false;
  badge.textContent = String(state.errors.length);
  if (state.errors.length === 1) openPanel("errors");
});

const indexBlocks = (node: any, object: any) => {
  if (Array.isArray(node)) {
    for (const item of node) indexBlocks(item, object);
    return;
  }
  if (!node || typeof node !== "object" || !node.id) return;
  blockOwner.set(node.id, object);
  blockById.set(node.id, node);
  for (const param of node.params || []) indexBlocks(param, object);
  for (const branch of node.statements || []) indexBlocks(branch, object);
};

window.tessRenderProjectDebug = function renderProjectDebug(loaded) {
  project = loaded;
  const nameById = new Map(
    project.objects.map((object: any) => [object.id, object.name]),
  );

  state.scenes = project.scenes.map((scene: any) => ({
    id: scene.id,
    name: scene.name,
    objects: project.objects
      .filter((object: any) => object.scene === scene.id)
      .map((object: any) => ({
        id: object.id,
        name: object.name,
        script: object.script,
      })),
  }));

  state.variables = (project.variables || [])
    .filter(
      (entry: any) =>
        entry.variableType !== "timer" && entry.variableType !== "answer",
    )
    .map((entry: any) => ({
      id: entry.id,
      name: entry.name,
      scope: entry.object ? nameById.get(entry.object) || "오브젝트" : "전역",
      kind: entry.variableType === "list" ? "리스트" : "변수",
      source: entry,
    }));
  state.messages = (project.messages || []).map((message: any) => ({
    id: message.id,
    name: message.name,
  }));
  state.functions = (project.functions || []).map(describeFunction);

  // Function code is drawn when expanded; block trees stay outside the reactive state (they are large).
  functionContentById.clear();
  for (const fn of project.functions || []) {
    try {
      // The definition block is a hat: the body follows in the rest of its stack (site project data), while
      // .ent files put the same body inside the definition block's slot. Both are read.
      const stack = JSON.parse(fn.content || "[]")[0] || [];
      const create = stack[0];
      const nested = create && create.statements && create.statements[0];
      functionContentById.set(
        fn.id,
        (nested && nested.length ? nested : stack.slice(1)) || [],
      );
      indexBlocks(stack, { id: "func:" + fn.id, name: fn.id });
    } catch (error) {
      /* shows only a notice on expand when unreadable */
    }
  }

  for (const object of project.objects) {
    try {
      indexBlocks(JSON.parse(object.script), object);
    } catch (e) {
      /* the list still shows when blocks cannot be read */
    }
  }
  if (project.objects.length > 0) showObject(project.objects[0]);
};

/** Ids of this block and the blocks plugged into its values; the real cause may be a child. */
window.tessCollectParamIds = function collectParamIds(node, out) {
  out = out || [];
  if (!node || typeof node !== "object" || !node.id) return out;
  out.push(node.id);
  for (const param of node.params || []) {
    if (param && typeof param === "object" && param.type)
      collectParamIds(param, out);
  }
  return out;
};

window.tessBlockDataById = blockById;

window.tessHighlightBlock = function highlightBlock(blockId) {
  const owner = blockOwner.get(blockId);
  if (!owner) return;
  if (state.currentId !== owner.id) showObject(owner);
  highlighted = window.tessCollectParamIds(blockById.get(blockId), []);
  touch();
  openPanel("objects");
  requestAnimationFrame(() => {
    const target = panel.querySelector('[data-block-id="' + blockId + '"]');
    if (target && target.scrollIntoView)
      target.scrollIntoView({ block: "center" });
  });
};

/** Opens the object picked on the run screen in the debugger. */
const selectObjectById = (objectId: string) => {
  const found =
    (project &&
      project.objects &&
      project.objects.find((o: any) => o.id === objectId)) ||
    blockOwner.get(objectId);
  if (!found || !found.script) return;
  showObject(found);
  openPanel("objects");
  // Long object lists may hide the picked row, so it is scrolled into view.
  requestAnimationFrame(() => {
    const row = panel.querySelector('[data-object-id="' + objectId + '"]');
    if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
  });
};

window.tessSelectObjectById = selectObjectById;

/** The pointer-in-a-frame glyph every devtools uses for this tool. */
function inspectIcon() {
  return h(
    "svg",
    { width: "15", height: "15", viewBox: "0 0 16 16", "aria-hidden": "true" },
    [
      h("path", {
        key: "frame",
        d: "M2.5 5.5v-3h3M13.5 5.5v-3h-3M2.5 10.5v3h3",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.4",
        "stroke-linecap": "round",
      }),
      h("path", {
        key: "arrow",
        d: "M7 6.4l5.6 3.2-2.4.6 1.5 2.7-1.3.8-1.5-2.7-1.6 1.9z",
        fill: "currentColor",
      }),
    ],
  );
}

/** Turns the pick tool on or off. Turning it off also releases the pin, so re-enabling starts unpinned. */
function toggleInspect() {
  state.inspecting = !state.inspecting;
  state.pinned = false;
  showInspectCursor();
}

/** While the tool is on, the stage cursor becomes a crosshair. */
function showInspectCursor() {
  const canvas = stageCanvas();
  const host = canvas?.parentElement ?? canvas;
  if (host && host.classList) {
    host.classList.toggle("debug-inspecting", state.inspecting);
  }
}

/**
 * Canvas drawing the Entry run screen.
 *
 * A plain `#workspace canvas` lookup is wrong: in boost mode (WebGL) PIXI creates invisible helper
 * canvases for text first, so the first match is a zero-size canvas and picking never starts. The
 * canvas is found by the name Entry gives it.
 */
function entryStageCanvas() {
  const named = document.getElementById("entryCanvas");
  if (named) return named;

  // If the name changed, the largest canvas on screen is the stage.
  let best = null;
  let bestArea = 0;
  for (const canvas of document.querySelectorAll("#workspace canvas")) {
    const rect = canvas.getBoundingClientRect();
    const area = rect.width * rect.height;
    if (area > bestArea) {
      best = canvas;
      bestArea = area;
    }
  }
  return best;
}

function stageCanvas() {
  try {
    return rt().stageCanvas();
  } catch (error) {
    return null;
  }
}

/**
 * Screen to stage coordinates. The stage centre is (0,0) and y grows upward.
 * The stage grid size comes from the runner; tessvm may not use 480x270.
 */
function toStagePoint(clientX: number, clientY: number) {
  const canvas = stageCanvas();
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const size = rt().stageSize();
  return {
    x: ((clientX - rect.left) / rect.width) * size.width - size.width / 2,
    y: size.height / 2 - ((clientY - rect.top) / rect.height) * size.height,
  };
}

/**
 * Whether the press is inside the run screen.
 *
 * Judged by the canvas rect, not by whether the target element is inside the stage: the "click to
 * start" overlay Entry shows while stopped sits **outside** `#workspace`.
 */
function insideStage(event: any) {
  const canvas = stageCanvas();
  if (!canvas) {
    // Without a canvas (or in tests) the stage box is used.
    const stage = document.getElementById("workspace");
    return Boolean(stage && stage.contains(event.target));
  }
  const rect = canvas.getBoundingClientRect();
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  );
}

/**
 * Finds objects at the point, front to back.
 *
 * Runner click events are not reliable: while stopped the "click to start" overlay (<div>) consumes
 * clicks before the canvas, and while running delivery depends on the renderer. Direct bounding-box
 * hits work whether stopped or running, 2D or WebGL.
 */
function stageObjects() {
  try {
    return rt().currentObjects();
  } catch (error) {
    return [];
  }
}

/** The runner's pixel answer, or `null` when unavailable; exceptions do not stop picking. */
function pixelHit(entity: any, x: number, y: number): boolean | null {
  try {
    return rt().hitTest(entity, x, y) ?? null;
  } catch (error) {
    return null;
  }
}

function objectAtPoint(clientX: number, clientY: number) {
  const point = toStagePoint(clientX, clientY);
  const objects = stageObjects();
  if (!point) return null;

  for (const object of objects) {
    const entity = object && object.entity;
    if (!entity) continue;
    try {
      if (typeof entity.getVisible === "function" && !entity.getVisible())
        continue;
      // Fully transparent objects count as absent; a transparent board covering the stage would
      // otherwise capture every pick.
      if (entity.effect && entity.effect.alpha === 0) continue;
      // Uses the runner's answer when it checks costume pixels at the point. Box checks alone would let an
      // empty 960x540 board capture the whole stage and hide objects beneath it.
      const exact = pixelHit(entity, point.x, point.y);
      if (exact !== null) {
        if (exact) return object;
        continue;
      }
      const halfWidth =
        Math.abs(entity.getWidth() * (entity.getScaleX() ?? 1)) / 2;
      const halfHeight =
        Math.abs(entity.getHeight() * (entity.getScaleY() ?? 1)) / 2;
      if (
        Math.abs(point.x - entity.getX()) <= halfWidth &&
        Math.abs(point.y - entity.getY()) <= halfHeight
      )
        return object;
    } catch (error) {
      /* skip this object */
    }
  }
  return null;
}

/** The stage-pick listeners are installed once, however often this is called. */
let stagePicksArmed = false;

window.tessWatchStagePicks = function watchStagePicks() {
  if (stagePicksArmed) return;
  stagePicksArmed = true;

  /**
   * Whether the event happened on the stage. With the tool off no event is ours; judged per event, not
   * from leftover state.
   */
  const ours = (event: any) => state.inspecting && insideStage(event);

  // Moving the mouse over the same object does not redraw the panel.
  let shownId: string | null = null;

  const track = (clientX: number, clientY: number) => {
    const object = objectAtPoint(clientX, clientY);
    const id = object && object.id ? String(object.id) : null;
    if (id === shownId) return;
    shownId = id;
    if (id) selectObjectById(id);
  };

  const onMove = (event: any) => {
    if (!ours(event) || state.pinned) return;
    track(event.clientX, event.clientY);
  };

  /**
   * A press pins the current pick; another press releases it. These clicks are for debugging and are
   * not passed to the work: the runner never sees them, so "when object clicked" does not fire and a
   * stopped work does not start.
   */
  const onDown = (event: any) => {
    if (!ours(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (state.pinned) {
      state.pinned = false;
      shownId = null;
      track(event.clientX, event.clientY);
      return;
    }
    track(event.clientX, event.clientY);
    state.pinned = shownId !== null;
  };

  // Follow-up events of the press are swallowed by the same rule. The "click to start" overlay on a
  // stopped work starts on click, so letting it through would start the work.
  const swallow = (event: any) => {
    if (!ours(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  // Leaving the stage with the tool on keeps the followed object open, so it stays inspectable while
  // the mouse moves to the panel.
  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("mousemove", onMove, true);
  // createjs uses mousedown and PIXI uses pointerdown; both are handled.
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("mousedown", onDown, true);
  document.addEventListener("mouseup", swallow, true);
  document.addEventListener("pointerup", swallow, true);
  document.addEventListener("click", swallow, true);
  document.addEventListener("keydown", (event: any) => {
    if (event.key === "Escape" && state.inspecting) toggleInspect();
  });
};

/** Rewrites value_of_index_from_list's "can not insert value to array" into a message with the list name and length. */
window.tessDescribeListIndexError = function describeListIndexError(
  reportedBlockId,
  err,
) {
  if (!err || err.message !== "can not insert value to array") return null;
  const find = (node: any): any => {
    if (!node || typeof node !== "object") return null;
    if (node.type === "value_of_index_from_list") return node;
    for (const param of node.params || []) {
      const found = find(param);
      if (found) return found;
    }
    return null;
  };
  const culprit = find(blockById.get(reportedBlockId));
  if (!culprit) return null;
  try {
    const listId = culprit.params && culprit.params[1];
    const indexParam = culprit.params && culprit.params[3];
    const indexText =
      indexParam &&
      typeof indexParam === "object" &&
      indexParam.type === "number" &&
      Array.isArray(indexParam.params)
        ? indexParam.params[0]
        : null;

    let listName = listId;
    let count = null;
    const list = listId ? liveList(listId) : null;
    if (list) {
      if (typeof list.getName === "function") listName = list.getName();
      if (typeof list.getArray === "function") count = list.getArray().length;
    }

    let message = "'" + (listName || "리스트") + "' 리스트에서 ";
    message += indexText !== null ? indexText + "번째" : "요청한";
    message += " 항목을 찾지 못했습니다";
    message += count === null ? "." : " (지금 " + count + "개 들어 있습니다).";
    return message;
  } catch (e) {
    return "리스트에서 요청한 위치의 항목을 찾지 못했습니다 (범위를 벗어났습니다).";
  }
};

// --- Canvas layout --------------------------------------------------------------
let resolutionFixed = false;

// Buffer size every hard-coded pixel offset inside entryjs assumes.
const ENTRY_BUFFER_WIDTH = 640;
const ENTRY_BUFFER_HEIGHT = 360;

/** Drawing buffer width to aim for: the widest the stage is ever shown at. */
const wantedBufferWidth = () => {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const wanted =
    Math.max(window.screen?.width || window.innerWidth, window.innerWidth) *
    dpr;
  return Math.round(Math.min(Math.max(wanted, 960), 1920));
};

/**
 * Rescales the ask() input box to the canvas buffer we actually use.
 * Entry draws it onto the canvas at raw pixel offsets (x 15, y 275, width 520)
 * that assume a 640x360 buffer, so a bigger buffer leaves it small in the
 * top-left corner. The stage-local submit button and the hit test both stay in
 * entry coordinates, so scaling every length by the same ratio lines them up.
 */
const scaleInputFieldToBuffer = (bufferW: any) => {
  const stage = window.Entry && Entry.stage;
  const ratio = bufferW / ENTRY_BUFFER_WIDTH;
  if (!stage || typeof stage.showInputField !== "function" || ratio === 1)
    return;
  const showInputField = stage.showInputField;
  stage.showInputField = function tessShowInputField(this: any, ...args: any[]) {
    showInputField.apply(this, args);
    const field = this.inputField;
    if (!field || field.tessScaled || typeof field.width !== "function") return;
    field.tessScaled = true;
    // These setters return undefined, so they cannot be chained. Lengths that
    // feed outerW/outerH go before the position so the last call redraws.
    for (const name of [
      "fontSize",
      "borderWidth",
      "borderRadius",
      "padding",
      "width",
      "height",
      "x",
      "y",
    ]) {
      field[name](field[name]() * ratio);
    }
    Entry.requestUpdateTwice = true;
  };
};

/** The drawing resolution is set only once; changing it clears the canvas and flickers. */
const setCanvasResolution = () => {
  if (resolutionFixed) return;
  try {
    const stage = window.Entry && Entry.stage;
    const canvasEl = stage && stage.canvas && stage.canvas.canvas;
    if (!canvasEl) return;

    const bufferW = wantedBufferWidth();
    // Boost mode draws through PIXI, which owns the canvas: writing to
    // canvasEl.width behind its back would leave it rendering into one corner.
    // Raising the renderer resolution instead keeps the stage in entry's
    // 640x360 space, so every hard-coded offset in entryjs still lands right.
    const renderer = stage._app && stage._app.renderer;
    if (
      renderer &&
      typeof renderer.resize === "function" &&
      typeof renderer.resolution === "number"
    ) {
      renderer.resolution = bufferW / ENTRY_BUFFER_WIDTH;
      renderer.resize(ENTRY_BUFFER_WIDTH, ENTRY_BUFFER_HEIGHT);
      // The interaction plugin keeps its own copy, taken once in setTargetElement,
      // and divides the raw buffer offset by it (mapPositionToPoint). Left at 1 it
      // reports hits at <resolution> times the real distance from the top-left.
      const interaction = renderer.plugins && renderer.plugins.interaction;
      if (interaction) interaction.resolution = renderer.resolution;
    } else {
      const bufferH = Math.round((bufferW * 9) / 16);
      canvasEl.width = bufferW;
      canvasEl.height = bufferH;
      stage.canvas.x = bufferW / 2;
      stage.canvas.y = bufferH / 2;
      stage.canvas.scaleX = bufferW / 480;
      stage.canvas.scaleY = bufferW / 480;
      scaleInputFieldToBuffer(bufferW);
    }
    Entry.requestUpdate = true;
    resolutionFixed = true;
  } catch (e) {
    /* falls back to Entry's default resolution */
  }
};

/**
 * Entry caches the canvas client rect and only refreshes it on window resize,
 * so mouse coordinate blocks read stale positions after the debug panel moves
 * or resizes the stage.
 */
const refreshBoundRect = () => {
  const stage = window.Entry && Entry.stage;
  if (stage && typeof stage.updateBoundRect === "function")
    stage.updateBoundRect();
};

/** Sizes only the canvas CSS to fill the remaining space at 16:9 (Entry runner). */
const entryLayoutCanvas = function layoutCanvas() {
  const workspace = document.getElementById("workspace");
  const canvas = document.getElementById("entryCanvas");
  if (!workspace || !canvas) return;
  const engineBar = document.querySelector(".entryEngine");
  const engineHeight = engineBar ? engineBar.getBoundingClientRect().height : 0;
  // clientWidth includes the padding (debug panel area), so it is subtracted.
  const panelWidth =
    parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--debug-panel-width",
      ),
    ) || 0;
  const availW = workspace.clientWidth - panelWidth;
  const availH = Math.max(workspace.clientHeight - engineHeight, 60);
  if (availW <= 0 || availH <= 0) return;
  const targetW = Math.min(availW, Math.floor((availH * 16) / 9));
  canvas.style.width = targetW + "px";
  canvas.style.height = Math.floor((targetW * 9) / 16) + "px";
  setCanvasResolution();
  refreshBoundRect();
};
/** Refits the stage; runner-specific work lives in the adapter. */
window.tessLayoutCanvas = function tessLayoutCanvas() {
  guard("무대 배치", undefined, () => rt().layoutCanvas());
};
window.addEventListener("resize", () => window.tessLayoutCanvas());

// Opening the panel slides the stage sideways over a CSS transition, so its
// final position is only known once that transition ends.
document
  .getElementById("workspace")
  ?.addEventListener("transitionend", (event) => {
    if (event.propertyName === "padding-right") refreshBoundRect();
  });

setInterval(() => {
  state.runState = engineState();
  if (state.open && (state.tab === "data" || state.tab === "objects"))
    state.tick += 1;
  window.tessWatchStagePicks?.();
  guard("무대 위치 재기", undefined, () => rt().refreshRect());
}, 400);
