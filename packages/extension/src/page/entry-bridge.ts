/**
 * @fileoverview A narrow `window.Entry` over a tessvm run.
 *
 * Page scripts that share a work's `$` variables poll entry's runtime objects:
 * `variableContainer` (variables, lists, functions), `engine` (state and the
 * run/stop toggles) and `block['func_<id>'].func`, which they wrap to see calls.
 * This object gives them the same shape over the vm.
 */
import type { Vm } from "../../../tessvm/src/runtime/engine.ts";
import type { Variable } from "../../../tessvm/src/runtime/model.ts";

/** Marks a work written for a `$` variable sharing extension. */
export const ONLINE_STATUS_VARIABLE = "$확장프로그램";

interface RawFunction {
  id?: unknown;
  content?: unknown;
}

interface RawBlock {
  type: string;
  params?: unknown[];
}

interface WorkShape {
  variables?: Array<{ name?: unknown }>;
  functions?: RawFunction[];
}

export interface EntryBridge {
  /** The `engine` object, so the player's own buttons go through whatever wraps it. */
  engine: { readonly state: string; toggleRun(): void; toggleStop(): void };
  dispose(): void;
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

/** Whether the work reads the sharing extension's status variable or defines `$` functions. */
export function wantsEntryBridge(work: WorkShape): boolean {
  return (work.variables ?? []).some((variable) => variable.name === ONLINE_STATUS_VARIABLE)
    || (work.functions ?? []).some((fn) => nameOf(fn).startsWith("$"));
}

/**
 * Pairs the built work's function ids with entry's own functions, whose names
 * keep the `$` a Tess name cannot hold. The build keeps their order; should the
 * counts differ, names are matched with everything but letters and digits removed.
 */
export function pairFunctions(work: WorkShape, built: WorkShape): Map<string, RawFunction> {
  const entry = work.functions ?? [];
  const made = built.functions ?? [];
  const pairs = new Map<string, RawFunction>();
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

/** Built function ids whose entry name starts with `$`: the calls the bridge reports. */
export function bridgedCalls(pairs: Map<string, RawFunction>): Set<string> {
  return new Set([...pairs].filter(([, fn]) => nameOf(fn).startsWith("$")).map(([id]) => id));
}

/** Entry's function record under the built id: the define head as `content`, param slots in `paramMap`. */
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

/**
 * Installs `window.Entry` for one run. `run` and `stop` are the player's own
 * actions; the engine toggles call them, so a wrapper on a toggle sees each one.
 */
export function mountEntryBridge(
  projectId: string,
  vm: Vm,
  pairs: Map<string, RawFunction>,
  run: () => void,
  stop: () => void,
): EntryBridge | null {
  const page = window as unknown as { Entry?: unknown };
  if (page.Entry !== undefined) return null;

  // Writes made while stopped carry into the next run, as with entry's run-start snapshot.
  const write = (variable: Variable, value: unknown) => {
    if (vm.state === "stop") variable.setStartValue(toValue(value));
    else variable.setValue(toValue(value));
  };
  const variableView = (variable: Variable) => ({
    id_: variable.id,
    name_: variable.name,
    get value_() {
      return variable.getValue();
    },
    getValue: () => variable.getValue(),
    setValue: (value: unknown) => write(variable, value),
  });
  const listView = (variable: Variable) => ({
    id_: variable.id,
    name_: variable.name,
    get array_() {
      return variable.array.map((item) => ({ data: item.data }));
    },
    set array_(items: Array<{ data?: unknown }>) {
      const values = (Array.isArray(items) ? items : []).map((item) => toValue(item?.data));
      if (vm.state === "stop") {
        variable.setStartArray(values);
      } else {
        variable.array = values.map((data) => ({ data }));
        variable.touch();
      }
    },
  });

  const functions: Record<string, ReturnType<typeof functionRecord>> = {};
  const block: Record<string, { func: (this: unknown, ...args: unknown[]) => unknown }> = {};
  const stub = function () {
    return undefined;
  };
  for (const [id, fn] of pairs) {
    functions[id] = functionRecord(id, fn);
    block[`func_${id}`] = { func: stub };
  }

  const engine = {
    get state() {
      return vm.state;
    },
    toggleRun() {
      run();
    },
    toggleStop() {
      stop();
    },
  };
  const entry = {
    projectId,
    engine,
    block,
    container: { objects_: [] as unknown[] },
    variableContainer: {
      variables_: vm.variables
        .filter((variable) => variable.kind === "variable" || variable.kind === "slide")
        .map(variableView),
      lists_: vm.variables.filter((variable) => variable.isList).map(listView),
      functions_: functions,
      getFunction: (id: string) => functions[id],
    },
  };

  // `this.values` holds the call's evaluated slots, which is what a wrapper reads its argument from.
  vm.onFunctionCall = (id, args) => {
    const schema = block[`func_${id}`];
    if (!schema) return;
    try {
      schema.func.call({ values: args, block: { type: `func_${id}` } });
    } catch (error) {
      console.warn(error);
    }
  };
  Object.defineProperty(window, "Entry", { value: entry, configurable: true, writable: true });

  return {
    engine,
    dispose() {
      vm.onFunctionCall = null;
      if (page.Entry === entry) delete page.Entry;
    },
  };
}
