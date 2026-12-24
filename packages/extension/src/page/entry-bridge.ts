/**
 * @fileoverview The `window.Entry` a page script finds while tessvm runs a work.
 *
 * Scripts written for entry's player read and write its runtime objects:
 * `variableContainer`, `container`, `engine`, `block['func_<id>'].func` and
 * events. This object has the same shape over the vm. It stands on the page and
 * on the frame entry's own player would have filled.
 *
 * What tessvm does itself is left out, so nothing does it twice: there is no
 * `stage`, and names starting with `@` (saving) are not listed. Scripts that
 * change entry's player itself find nothing to change here and work on the real
 * one, which the vanilla mode brings back.
 */
import type { Vm } from "../../../tessvm/src/runtime/engine.ts";
import type { Target, Variable } from "../../../tessvm/src/runtime/model.ts";
import { STORE_PREFIX, saveFunctionKind } from "../../../tessvm/src/runtime/save.ts";

interface RawFunction {
  id?: unknown;
  content?: unknown;
}

interface RawBlock {
  type: string;
  params?: unknown[];
}

interface RawNamed {
  id?: unknown;
  name?: unknown;
}

interface RawVariable extends RawNamed {
  variableType?: unknown;
  object?: unknown;
}

export interface WorkShape {
  objects?: RawNamed[];
  variables?: RawVariable[];
  functions?: RawFunction[];
}

export interface EntryEngine {
  readonly state: string;
  toggleRun(): void;
  toggleStop(): void;
  togglePause(): void;
}

export interface EntryBridge {
  /** The `engine` object, so the player's own buttons go through whatever wraps it. */
  engine: EntryEngine;
  /** Follows the vm: state events, and a frame that was reloaded. */
  sync(): void;
  dispose(): void;
}

export interface EntryBridgeOptions {
  projectId: string;
  vm: Vm;
  /** The work as entry has it, and as it was built for the vm. */
  work: WorkShape;
  built: WorkShape;
  /** The player's own actions; the engine toggles call them. */
  run(): void;
  stop(): void;
  pause(): void;
  /** The frame entry's player would run in, held empty. */
  frame?: HTMLIFrameElement | null;
}

const isBlock = (value: unknown): value is RawBlock =>
  !!value && typeof value === "object" && typeof (value as RawBlock).type === "string";

/** The block with only `type` and `params`, in that key order. */
function plain(value: unknown): unknown {
  return isBlock(value)
    ? { type: value.type, params: (value.params ?? []).map(plain) }
    : value;
}

function stacksOf(content: unknown): unknown[][] {
  if (typeof content === "string") {
    try {
      return JSON.parse(content) as unknown[][];
    } catch {
      return [];
    }
  }
  return Array.isArray(content) ? (content as unknown[][]) : [];
}

function defineOf(fn: RawFunction): RawBlock | undefined {
  return stacksOf(fn.content)
    .flat()
    .find((block): block is RawBlock => isBlock(block) && block.type.startsWith("function_create"));
}

/** The function's first label, which is its name. */
function nameOf(fn: RawFunction): string {
  const head = defineOf(fn)?.params?.[0];
  return isBlock(head) && head.type === "function_field_label" ? String(head.params?.[0] ?? "") : "";
}

/**
 * Pairs the built work's function ids with entry's own functions, whose names
 * keep the `$` a Tess name cannot hold. The build keeps their order, except that
 * the save functions are written again at the end, so those pair by kind. Should
 * the counts differ, names are matched with everything but letters and digits removed.
 */
export function pairFunctions(work: WorkShape, built: WorkShape): Map<string, RawFunction> {
  const pairs = new Map<string, RawFunction>();
  const kindOf = (fn: RawFunction) => saveFunctionKind(nameOf(fn));
  const saves = (work.functions ?? []).filter(kindOf);
  for (const fn of (built.functions ?? []).filter(kindOf)) {
    const save = saves.find((candidate) => kindOf(candidate) === kindOf(fn));
    if (save) pairs.set(String(fn.id), save);
  }
  const entry = (work.functions ?? []).filter((fn) => !kindOf(fn));
  const made = (built.functions ?? []).filter((fn) => !kindOf(fn));
  if (entry.length === made.length) {
    made.forEach((fn, index) => pairs.set(String(fn.id), entry[index]!));
    return pairs;
  }
  const bare = (fn: RawFunction) => nameOf(fn).replace(/[^\p{L}\p{N}]/gu, "");
  const waiting = [...entry];
  for (const fn of made) {
    const at = waiting.findIndex((candidate) => bare(candidate) === bare(fn));
    if (at >= 0) pairs.set(String(fn.id), waiting.splice(at, 1)[0]!);
  }
  return pairs;
}

/** Built function ids whose entry name starts with `$`: calls reported from the first run on. */
export function bridgedCalls(pairs: Map<string, RawFunction>): Set<string> {
  return new Set([...pairs].filter(([, fn]) => nameOf(fn).startsWith("$")).map(([id]) => id));
}

/** Entry ids by built id. Names may repeat, so same-named items pair in order. */
function pairIds<T extends RawNamed>(entry: T[], built: T[], keyOf: (item: T, isBuilt: boolean) => string) {
  const waiting = new Map<string, string[]>();
  for (const item of entry) {
    const key = keyOf(item, false);
    waiting.set(key, [...(waiting.get(key) ?? []), String(item.id)]);
  }
  const ids = new Map<string, string>();
  for (const item of built) {
    const id = waiting.get(keyOf(item, true))?.shift();
    if (id !== undefined) ids.set(String(item.id), id);
  }
  return ids;
}

/** Entry's function record: the define head as `content`, param slots in `paramMap`. */
function functionRecord(id: string, fn: RawFunction) {
  const define = defineOf(fn);
  const head = define?.params?.[0];
  const paramMap: Record<string, number> = {};
  let node = head;
  while (isBlock(node)) {
    if (node.type === "function_field_string" || node.type === "function_field_boolean") {
      const slot = node.params?.[0];
      if (isBlock(slot)) paramMap[slot.type] = Object.keys(paramMap).length;
    } else if (node.type !== "function_field_label") {
      break;
    }
    node = node.params?.[1];
  }
  return {
    id,
    content: [[{ type: define?.type ?? "function_create", params: [plain(head)] }]],
    paramMap,
  };
}

/** Values entry keeps that the vm does not: null reads as empty, others as text. */
function toValue(value: unknown): string | number {
  if (typeof value === "number" || typeof value === "string") return value;
  return value === null || value === undefined ? "" : String(value);
}

const isSaved = (name: string) => name.trim().startsWith(STORE_PREFIX);

/** The frame's window, or null where its origin differs from the page's. */
function readable(frame: HTMLIFrameElement): { Entry?: unknown } | null {
  const inner = frame.contentWindow as { Entry?: unknown } | null;
  try {
    void inner?.Entry;
    return inner;
  } catch {
    return null;
  }
}

/** Installs `window.Entry` for one loaded work. Null where the page already has one. */
export function mountEntryBridge(options: EntryBridgeOptions): EntryBridge | null {
  const { projectId, vm, work, built } = options;
  const page = window as unknown as { Entry?: unknown };
  if (page.Entry !== undefined) return null;

  const objectIds = pairIds(work.objects ?? [], built.objects ?? [], (item) => String(item.name));
  const objectId = (id: unknown) => objectIds.get(String(id)) ?? String(id);
  const variableIds = pairIds(work.variables ?? [], built.variables ?? [], (item, isBuilt) =>
    JSON.stringify([
      item.variableType === "list",
      item.name,
      item.object ? (isBuilt ? objectId(item.object) : item.object) : null,
    ]));

  // Writes made while stopped carry into the next run, as with entry's run-start snapshot.
  const write = (variable: Variable, value: unknown) => {
    if (vm.state === "stop") variable.setStartValue(toValue(value));
    else variable.setValue(toValue(value));
  };
  const common = (variable: Variable) => ({
    id_: variableIds.get(variable.id) ?? variable.id,
    name_: variable.name,
    object_: variable.objectId === null ? null : objectId(variable.objectId),
    isCloud_: variable.isCloud,
    isRealTime_: variable.isRealTime,
    getId() {
      return this.id_;
    },
    getName: () => variable.name,
    isVisible: () => variable.visible,
    setVisible: (visible: unknown) => {
      variable.visible = Boolean(visible);
    },
  });
  const variableView = (variable: Variable) => ({
    ...common(variable),
    type: variable.kind,
    get value_() {
      return variable.getValue();
    },
    set value_(value: unknown) {
      write(variable, value);
    },
    getValue: () => variable.getValue(),
    setValue: (value: unknown) => write(variable, value),
  });

  /** Copies of lists read in this task. Items changed in place are written back when it ends. */
  const lent = new Map<Variable, { items: Array<{ data: unknown }>; before: unknown[]; revision: number }>();
  const returnLists = () => {
    const loans = [...lent];
    lent.clear();
    for (const [variable, { items, before, revision }] of loans) {
      const same = items.length === before.length && items.every((item, at) => item?.data === before[at]);
      if (!same && variable.revision === revision) writeList(variable, items);
    }
  };
  const readList = (variable: Variable) => {
    const loan = lent.get(variable);
    if (loan?.revision === variable.revision) return loan.items;
    const items = variable.array.map((item) => ({ data: item.data as unknown }));
    if (!lent.size) queueMicrotask(returnLists);
    lent.set(variable, { items, before: items.map((item) => item.data), revision: variable.revision });
    return items;
  };
  const writeList = (variable: Variable, items: unknown) => {
    const values = (Array.isArray(items) ? items : []).map((item: { data?: unknown } | null) => toValue(item?.data));
    if (vm.state === "stop") {
      variable.setStartArray(values);
    } else {
      variable.array = values.map((data) => ({ data }));
      variable.touch();
    }
  };
  const listView = (variable: Variable) => {
    /** Entry's list methods, whose positions count from 1. */
    const splice = (index: number, remove: number, ...values: unknown[]) => {
      const items: Array<{ data: unknown }> = variable.array.slice();
      items.splice(index - 1, remove, ...values.map((data) => ({ data })));
      writeList(variable, items);
    };
    return {
      ...common(variable),
      type: "list",
      get array_() {
        return readList(variable);
      },
      set array_(items: unknown) {
        writeList(variable, items);
      },
      getArray: () => readList(variable),
      setArray: (items: unknown) => writeList(variable, items),
      appendValue: (value: unknown) => splice(variable.array.length + 1, 0, value),
      insertValue: (index: number, value: unknown) => splice(index, 0, value),
      replaceValue: (index: number, value: unknown) => splice(index, 1, value),
      deleteValue: (index: number) => splice(index, 1),
    };
  };

  const functions: Record<string, ReturnType<typeof functionRecord>> = {};
  type BlockFunc = (this: unknown, ...args: unknown[]) => unknown;
  const block: Record<string, { func: BlockFunc }> = {};
  const hooks = new Map<string, { type: string; func: BlockFunc }>();
  /** Stands for entry's own `func`; the vm runs the body itself, after the call is reported. */
  const runBody: BlockFunc = () => undefined;
  for (const [builtId, fn] of pairFunctions(work, built)) {
    if (isSaved(nameOf(fn))) continue;
    const id = String(fn.id ?? builtId);
    const hook = { type: `func_${id}`, func: runBody };
    functions[id] = functionRecord(id, fn);
    hooks.set(builtId, hook);
    block[hook.type] = {
      get func() {
        return hook.func;
      },
      // A replaced `func` needs its calls reported, which the vm compiles in for the next run.
      set func(func: BlockFunc) {
        hook.func = func;
        if (typeof func === "function" && func !== runBody) vm.reportCall(builtId);
      },
    };
  }

  // `this.values` holds the call's evaluated slots, which is what a wrapper reads its argument from.
  vm.onFunctionCall = (id, args) => {
    const hook = hooks.get(id);
    if (typeof hook?.func !== "function" || hook.func === runBody) return;
    try {
      hook.func.call({ values: args, block: { type: hook.type } });
    } catch (error) {
      console.warn(error);
    }
  };

  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const dispatch = (name: string, ...args: unknown[]) => {
    for (const listener of [...(listeners.get(name) ?? [])]) {
      try {
        listener.apply(window, args);
      } catch (error) {
        console.warn(error);
      }
    }
  };

  const engine = {
    isLoaded: true,
    get state() {
      return vm.state;
    },
    isState: (state: string) => vm.state.includes(state),
    toggleRun() {
      returnLists();
      options.run();
      sync();
    },
    toggleStop() {
      if (vm.state !== "stop") dispatch("beforeStop");
      options.stop();
      sync();
    },
    togglePause() {
      options.pause();
      sync();
    },
  };

  const sceneView = (id: string) => ({ id, name: vm.scenes.find((scene) => scene.id === id)?.name ?? "" });
  const objectView = (target: Target) => ({
    id: objectId(target.id),
    name: target.name,
    objectType: target.objectType,
    scene: sceneView(target.sceneId),
    get entity() {
      return target.entity;
    },
    get clonedEntities() {
      return target.clones;
    },
    getClonedEntities: () => target.getClonedEntities(),
    getName: () => target.name,
    script: { getThreads: () => [] as unknown[] },
  });
  const objects = vm.targets.map(objectView);
  const shared = vm.variables.filter((variable) => variable.objectId !== null || !isSaved(variable.name));
  const variables = shared.filter((variable) => variable.kind === "variable" || variable.kind === "slide").map(variableView);
  const lists = shared.filter((variable) => variable.isList).map(listView);

  const entry = {
    projectId,
    type: "minimize",
    isLoadProject: true,
    loaded: true,
    get FPS() {
      return vm.frameRate;
    },
    get tickTime() {
      return Math.floor(1000 / vm.frameRate);
    },
    engine,
    block,
    scene: {
      get selectedScene() {
        return sceneView(vm.currentSceneId);
      },
      getScenes: () => vm.scenes.map((scene) => sceneView(scene.id)),
    },
    container: {
      objects_: objects,
      getAllObjects: () => objects,
      getObject: (id: string) => objects.find((object) => object.id === id),
      getObjectByName: (name: string) => objects.find((object) => object.name === name),
    },
    variableContainer: {
      variables_: variables,
      lists_: lists,
      functions_: functions,
      getFunction: (id: string) => functions[id],
      getVariable: (id: string) => variables.find((variable) => variable.id_ === id),
      getList: (id: string) => lists.find((list) => list.id_ === id),
      getVariableByName: (name: string) => variables.find((variable) => variable.name_ === name),
      getListByName: (name: string) => lists.find((list) => list.name_ === name),
      mapVariable: (visit: (variable: unknown, param?: unknown) => void, param?: unknown) =>
        variables.forEach((variable) => visit(variable, param)),
      mapList: (visit: (list: unknown, param?: unknown) => void, param?: unknown) =>
        lists.forEach((list) => visit(list, param)),
    },
    addEventListener(name: string, listener: unknown) {
      if (typeof listener === "function") {
        listeners.set(name, [...(listeners.get(name) ?? []), listener as () => void]);
      }
      return true;
    },
    removeEventListener(name: string, listener: unknown) {
      listeners.set(name, (listeners.get(name) ?? []).filter((candidate) => candidate !== listener));
    },
    removeAllEventListener(name: string) {
      listeners.delete(name);
    },
    dispatchEvent: dispatch,
  };

  Object.defineProperty(window, "Entry", { value: entry, configurable: true, writable: true });
  let reblanked = false;
  /** The held frame's window; null while unreadable or once given back to entry's player. */
  const framePage = () => {
    const frame = options.frame;
    if (!frame?.isConnected || frame.getAttribute("src") !== "about:blank") return null;
    const inner = readable(frame);
    if (inner) reblanked = false;
    else if (!reblanked) {
      // Firefox gives a frame blanked by a content script an opaque origin; blanking it from the page restores ours.
      reblanked = true;
      frame.contentWindow?.location.replace("about:blank");
    }
    return inner;
  };

  let state = vm.state;
  function sync(): void {
    const now = vm.state;
    if (now !== state) {
      const was = state;
      state = now;
      if (now === "stop") dispatch("stop");
      else if (now === "run") dispatch("run");
      else if (was === "run") dispatch("pause");
    }
    const inner = framePage();
    if (inner && inner.Entry === undefined) {
      Object.defineProperty(inner, "Entry", { value: entry, configurable: true, writable: true });
    }
  }
  sync();

  return {
    engine,
    sync,
    dispose() {
      const inner = options.frame ? readable(options.frame) : null;
      if (inner?.Entry === entry) delete inner.Entry;
      listeners.clear();
      vm.onFunctionCall = null;
      if (page.Entry === entry) delete page.Entry;
    },
  };
}
