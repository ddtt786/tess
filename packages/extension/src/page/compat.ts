/**
 * @fileoverview Vanilla-compat layer for works that use tessvm's `$` names.
 *
 * Installs, into the project open in Entry's editor, one hidden text-box
 * object per scene (the "mother") plus one table. The mother's blocks drive
 * the work's existing `$` variables from vanilla input, so the work behaves
 * roughly as it does under tessvm. Nothing else in the project is touched and
 * no variable, list, message or function is created.
 *
 * Entry's table blocks count the header as row 1: row 2 holds the short copy
 * text and the mother's state, and the last header cell holds the long copy text.
 */

import { TESSVM_MESSAGE_IDS, TESSVM_VARIABLE_IDS } from "@tess/core";

/** Object name prefix that marks a mother; tessvm skips objects named or labelled this way. */
export const COMPAT_PREFIX = "tessapi";
const LEGACY_COMPAT_PREFIX = "tessvm 호환";
export const COMPAT_VERSION = 9;
export const COMPAT_OBJECT_NAME = `${COMPAT_PREFIX} v${COMPAT_VERSION}`;
export const COMPAT_TABLE_NAME = COMPAT_PREFIX;
const VERSION_RE = new RegExp(`^(?:${COMPAT_PREFIX}|${LEGACY_COMPAT_PREFIX})\\s+v(\\d+)\\b`);

/** Mouse-lock emulation: box half-size in stage units and edge turn rate per frame. */
export const LOCK_BOX_X = 120;
export const LOCK_BOX_Y = 67.5;
export const LOCK_EDGE_GAIN = 0.2;

/** Entry key codes. Ctrl/Alt+arrows drive the wheel, backquote stands in for the middle button. */
export const KEYS = {
  ctrl: 17,
  alt: 18,
  esc: 27,
  left: 37,
  up: 38,
  right: 39,
  down: 40,
  v: 86,
  middle: 192,
} as const;

/**
 * Table columns, 1-based as Entry's table blocks count them. Entry treats a cell
 * holding "" as missing and stops writing to it, so no cell is ever left empty:
 * the copy baseline is kept with a `#` prefix in its own state column.
 */
const COL = {
  text: 1,
  value: 2,
  prevX: 3,
  prevY: 4,
  locked: 5,
  justDown: 6,
  low: 7,
  middle: 8,
  baseline: 9,
  long: 10,
  word: 11,
} as const;
/** Header row. The pie's summary line shows the first two (whitespace hides both labels). */
const FIELDS = [
  " ",
  "  ",
  "이전 x",
  "이전 y",
  "잠금",
  "방금 누름",
  "누른 버튼",
  "가운데",
  "복사 기준",
  "-",
  "--",
];
/** The single data row (row 1 is the header): short copy text, chart value 0, state. */
const STATE_ROW = "2";
const HEADER_ROW = "1";
/**
 * Longest copy text (Entry string length) that fits the pie's side panel; longer
 * text overflows the panel row and disappears.
 */
export const SHORT_COPY_MAX = 12;
/**
 * Chart 0: pie of value 0 draws nothing and lists the short copy text alone in its
 * side panel, where a triple click selects exactly that text.
 * Chart 1: no series, so only the summary line shows, full width and wrapping,
 * with the long copy text as the x-axis column name.
 * Chart 2: the same for one long word, padded with spaces so a double click
 * selects exactly the word, even the part past the screen edge.
 */
const COPY_CHARTS = [
  { type: "pie", title: "오른쪽 글을 세 번 클릭하고 Ctrl+C ▶▶▶", xIndex: COL.text - 1, yIndex: -1, categoryIndexes: [COL.value - 1] },
  { type: "bar", title: "바로 아래 글을 드래그하고 Ctrl+C", xIndex: COL.long - 1, yIndex: -1, categoryIndexes: [] as number[] },
  { type: "bar", title: "바로 아래 글을 더블클릭하고 Ctrl+C", xIndex: COL.word - 1, yIndex: -1, categoryIndexes: [] as number[] },
];
/** Characters that end a double-click word selection; text holding any of them is not one word. */
const WORD_BREAKS = [" ", ".", "/", "-", ":"];

export const COMPAT_NAMES = {
  tessvm: ["$TESSVM"],
  clipboard: ["$CLIPBOARD"],
  mouseLock: ["$MOUSE_LOCK", "$M_LOCK"],
  mouseButtons: ["$MOUSE_BUTTONS", "$M_BUTTONS"],
  deltaX: ["$DELTA_X"],
  deltaY: ["$DELTA_Y"],
  scrollX: ["$SCROLL_X"],
  scrollY: ["$SCROLL_Y"],
} as const;
export const SCROLL_MESSAGE = "$SCROLL";

/** Variable and message ids the mother binds to; absent names are null. */
export interface CompatBindings {
  tessvm: string | null;
  clipboard: string | null;
  mouseLock: string | null;
  mouseButtons: string[];
  deltaX: string | null;
  deltaY: string | null;
  scrollX: string | null;
  scrollY: string | null;
  scroll: string | null;
  /** Hide Entry's answer box at start: the work itself has no answer blocks. */
  hideAnswer: boolean;
}

export interface EntryBlock {
  id: string;
  x: number;
  y: number;
  type: string;
  params: unknown[];
  statements: EntryBlock[][];
  movable: null;
  deletable: 1;
  emphasized: false;
  readOnly: null;
  copyable: true;
  assemble: true;
  extensions: [];
}

export const isCompatName = (name: unknown): boolean =>
  typeof name === "string" &&
  (name.startsWith(COMPAT_PREFIX) || name.startsWith(LEGACY_COMPAT_PREFIX));

const isCompatTableName = (name: unknown): boolean =>
  name === COMPAT_TABLE_NAME || name === LEGACY_COMPAT_PREFIX;

/** True when the bindings leave the mother nothing to drive. */
export function hasWork(b: CompatBindings): boolean {
  return Boolean(
    b.clipboard ||
    b.mouseButtons.length ||
    b.scrollY ||
    b.scrollX ||
    b.scroll ||
    (b.mouseLock && (b.deltaX || b.deltaY)),
  );
}

/** The `$` names the mother will drive, for the panel. */
export function describe(
  b: CompatBindings,
  names: (id: string) => string,
): string[] {
  const ids = [
    b.clipboard,
    b.mouseLock,
    ...b.mouseButtons,
    b.deltaX,
    b.deltaY,
    b.scrollX,
    b.scrollY,
  ];
  const out = ids.filter((id): id is string => Boolean(id)).map(names);
  if (b.scroll) out.push(SCROLL_MESSAGE);
  return out;
}

/** Columns that are not mother state: copy text and chart value. */
const COPY_COLS = ["text", "value", "long", "word"] as const;
export type StateKey = Exclude<keyof typeof COL, (typeof COPY_COLS)[number]>;
export const STATE_KEYS = Object.keys(COL).filter(
  (key) => !(COPY_COLS as readonly string[]).includes(key),
) as StateKey[];

/**
 * Where the mother keeps its state: the compat table (editor install), or
 * global variables (object-file template, which cannot carry a table).
 * Copying into a chart needs the table.
 */
export type CompatStore =
  | { kind: "table"; tableId: string }
  | { kind: "variables"; ids: Record<StateKey, string> };

/** Id prefix of the template's state variables. */
export const STATE_ID_PREFIX = "tessvm-state-";

/**
 * Builds the mother's script: an array of block stacks, as Entry stores it.
 *
 * @param b variable and message ids to bind
 * @param store where the state lives
 * @param newId block id source
 */
export function buildScript(
  b: CompatBindings,
  store: CompatStore,
  newId: () => string,
): EntryBlock[][] {
  const blk = (
    type: string,
    params: unknown[] = [],
    statements: EntryBlock[][] = [],
  ): EntryBlock => ({
    id: newId(),
    x: 0,
    y: 0,
    type,
    params,
    statements,
    movable: null,
    deletable: 1,
    emphasized: false,
    readOnly: null,
    copyable: true,
    assemble: true,
    extensions: [],
  });
  const num = (n: number) => blk("number", [String(n)]);
  const txt = (s: string) => blk("text", [s]);
  const getVar = (id: string) => blk("get_variable", [id, null]);
  const setVar = (id: string, value: EntryBlock) =>
    blk("set_variable", [id, value, null]);
  const changeVar = (id: string, value: EntryBlock) =>
    blk("change_variable", [id, value, null]);
  const calc = (
    a: EntryBlock,
    op: "PLUS" | "MINUS" | "MULTI" | "DIVIDE",
    c: EntryBlock,
  ) => blk("calc_basic", [a, op, c]);
  const abs = (a: EntryBlock) => blk("calc_operation", [null, a, null, "abs"]);
  const eq = (a: EntryBlock, c: EntryBlock) =>
    blk("boolean_basic_operator", [a, "EQUAL", c]);
  const and = (a: EntryBlock, c: EntryBlock) =>
    blk("boolean_and_or", [a, "AND", c]);
  const or = (a: EntryBlock, c: EntryBlock) =>
    blk("boolean_and_or", [a, "OR", c]);
  const not = (a: EntryBlock) => blk("boolean_not", [null, a, null]);
  const pressed = (code: number) =>
    blk("is_press_some_key", [String(code), null]);
  const mouse = (axis: "x" | "y") =>
    blk("coordinate_mouse", [null, axis, null]);
  const cell = (key: StateKey) =>
    store.kind === "table"
      ? blk("get_value_from_table", [
          store.tableId,
          txt(STATE_ROW),
          txt(String(COL[key])),
          null,
        ])
      : getVar(store.ids[key]);
  const setCell = (key: StateKey, value: EntryBlock) =>
    store.kind === "table"
      ? blk("set_value_from_table", [
          store.tableId,
          txt(STATE_ROW),
          txt(String(COL[key])),
          value,
          null,
        ])
      : setVar(store.ids[key], value);
  const table = store.kind === "table" ? store.tableId : null;
  const marked = (value: EntryBlock) =>
    blk("combine_something", [null, txt("#"), null, value, null]);
  const nonEmpty = (value: () => EntryBlock) => not(eq(value(), txt("")));
  // True when none of WORD_BREAKS occurs in the value.
  const oneWord = (value: () => EntryBlock) =>
    WORD_BREAKS.map((ch) => eq(blk("index_of_string", [null, value(), null, txt(ch), null]), num(0)))
      .reduce((a, c) => and(a, c));
  const when = (cond: EntryBlock, body: EntryBlock[]) =>
    blk("_if", [cond, null], [body]);
  const either = (cond: EntryBlock, yes: EntryBlock[], no: EntryBlock[]) =>
    blk("if_else", [cond, null, null], [yes, no]);
  const forever = (body: EntryBlock[]) =>
    blk("repeat_inf", [null, null], [body]);
  const waitUntil = (cond: EntryBlock) => blk("wait_until_true", [cond, null]);
  const nextFrame = () => blk("wait_second", [num(0), null]);
  const onKey = (code: number) =>
    blk("when_some_key_pressed", [null, String(code)]);
  const each = (ids: string[], make: (id: string) => EntryBlock) =>
    ids.map(make);

  // Stops the thread when the work runs under tessvm.
  const gate = (): EntryBlock[] =>
    b.tessvm
      ? [
          when(eq(getVar(b.tessvm), num(1)), [
            blk("stop_object", ["thisThread", null]),
          ]),
        ]
      : [];

  // Stage overflow past the box edge: max(0, v - edge) + min(0, v + edge).
  const overflow = (v: () => EntryBlock, edge: number) =>
    calc(
      calc(
        calc(
          calc(v(), "MINUS", num(edge)),
          "PLUS",
          abs(calc(v(), "MINUS", num(edge))),
        ),
        "DIVIDE",
        num(2),
      ),
      "PLUS",
      calc(
        calc(
          calc(v(), "PLUS", num(edge)),
          "MINUS",
          abs(calc(v(), "PLUS", num(edge))),
        ),
        "DIVIDE",
        num(2),
      ),
    );
  const delta = (axis: "x" | "y", prev: StateKey, edge: number) =>
    calc(
      calc(mouse(axis), "MINUS", cell(prev)),
      "PLUS",
      calc(
        overflow(() => mouse(axis), edge),
        "MULTI",
        num(LOCK_EDGE_GAIN),
      ),
    );

  const lock = b.mouseLock && (b.deltaX || b.deltaY) ? b.mouseLock : null;
  // Built per call: each start head needs its own blocks, ids included.
  const mainLoop = (): EntryBlock[] => {
    const loop: EntryBlock[] = [];
    if (b.clipboard && table) {
      loop.push(
        when(not(eq(marked(getVar(b.clipboard)), cell("baseline"))), [
          setCell("baseline", marked(getVar(b.clipboard))),
          when(
            nonEmpty(() => getVar(b.clipboard!)),
            [
              blk("set_value_from_table", [
                table,
                txt(STATE_ROW),
                txt(String(COL.text)),
                getVar(b.clipboard),
                null,
              ]),
              blk("set_value_from_table", [
                table,
                txt(HEADER_ROW),
                txt(String(COL.long)),
                getVar(b.clipboard),
                null,
              ]),
              blk("set_value_from_table", [
                table,
                txt(HEADER_ROW),
                txt(String(COL.word)),
                blk("combine_something", [
                  null,
                  txt(" "),
                  null,
                  blk("combine_something", [null, getVar(b.clipboard), null, txt(" "), null]),
                  null,
                ]),
                null,
              ]),
              either(
                blk("boolean_basic_operator", [
                  blk("length_of_string", [null, getVar(b.clipboard), null]),
                  "LESS_OR_EQUAL",
                  num(SHORT_COPY_MAX),
                ]),
                [blk("open_table_chart", [table, 0, null])],
                [
                  either(
                    oneWord(() => getVar(b.clipboard!)),
                    [blk("open_table_chart", [table, 2, null])],
                    [blk("open_table_chart", [table, 1, null])],
                  ),
                ],
              ),
            ],
          ),
        ]),
      );
    }
    if (lock) {
      const zero = [
        ...(b.deltaX ? [setVar(b.deltaX, num(0))] : []),
        ...(b.deltaY ? [setVar(b.deltaY, num(0))] : []),
      ];
      loop.push(
        either(
          eq(getVar(lock), num(1)),
          [
            when(eq(cell("locked"), num(0)), [
              setCell("prevX", mouse("x")),
              setCell("prevY", mouse("y")),
              setCell("locked", num(1)),
            ]),
            ...(b.deltaX
              ? [setVar(b.deltaX, delta("x", "prevX", LOCK_BOX_X))]
              : []),
            ...(b.deltaY
              ? [setVar(b.deltaY, delta("y", "prevY", LOCK_BOX_Y))]
              : []),
            setCell("prevX", mouse("x")),
            setCell("prevY", mouse("y")),
          ],
          [
            when(eq(cell("locked"), num(1)), [
              setCell("locked", num(0)),
              ...zero,
            ]),
          ],
        ),
      );
    }
    return loop;
  };
  const hasLoop = Boolean((b.clipboard && table) || lock);

  const starts = (body: () => EntryBlock[]) => [
    [blk("when_run_button_click", [null]), ...gate(), ...body()],
    [blk("when_scene_start", [null]), ...gate(), ...body()],
  ];
  const stacks: EntryBlock[][] = [];
  if (hasLoop || b.mouseButtons.length) {
    stacks.push(
      ...starts(() => [
        ...(b.clipboard && b.hideAnswer
          ? [blk("set_visible_answer", ["HIDE", null])]
          : []),
        ...(["locked", "justDown", "low", "middle"] as const).map((key) =>
          setCell(key, num(0)),
        ),
        ...each(b.mouseButtons, (id) => setVar(id, num(0))),
        ...(b.clipboard && table
          ? [setCell("baseline", marked(getVar(b.clipboard)))]
          : []),
        ...(hasLoop ? [forever(mainLoop())] : []),
      ]),
    );
  }
  if (b.clipboard) {
    const clip = b.clipboard;
    stacks.push(
      ...starts(() => [
        forever([
          waitUntil(and(pressed(KEYS.ctrl), pressed(KEYS.v))),
          blk("ask_and_wait", [txt("붙여넣을 텍스트를 입력하세요"), null]),
          ...(table
            ? [
                setCell(
                  "baseline",
                  marked(blk("get_canvas_input_value", [null])),
                ),
              ]
            : []),
          setVar(clip, blk("get_canvas_input_value", [null])),
          waitUntil(not(pressed(KEYS.v))),
        ]),
      ]),
    );
  }
  if (b.mouseButtons.length) {
    const buttons = b.mouseButtons;
    // A press is classified on the frame after mousedown: a wheel press leaves is_clicked false.
    stacks.push([
      blk("mouse_clicked", [null]),
      ...gate(),
      setCell("justDown", num(1)),
      either(
        blk("is_clicked", [null]),
        [setCell("low", num(1))],
        [setCell("low", num(2))],
      ),
      ...each(buttons, (id) => changeVar(id, cell("low"))),
      nextFrame(),
      setCell("justDown", num(0)),
    ]);
    // A tap released before the press was seen still counts as one left-button frame.
    stacks.push([
      blk("mouse_click_cancled", [null]),
      ...gate(),
      when(eq(cell("justDown"), num(1)), [
        ...each(buttons, (id) =>
          changeVar(id, calc(num(1), "MINUS", cell("low"))),
        ),
        setCell("low", num(1)),
        nextFrame(),
      ]),
      ...each(buttons, (id) =>
        changeVar(id, calc(num(0), "MINUS", cell("low"))),
      ),
      setCell("low", num(0)),
    ]);
    stacks.push([
      onKey(KEYS.middle),
      ...gate(),
      when(eq(cell("middle"), num(0)), [
        setCell("middle", num(1)),
        ...each(buttons, (id) => changeVar(id, num(4))),
        waitUntil(not(pressed(KEYS.middle))),
        ...each(buttons, (id) => changeVar(id, num(-4))),
        setCell("middle", num(0)),
      ]),
    ]);
  }
  if (b.scrollY || b.scrollX || b.scroll) {
    // Poll pressed keys instead of when_some_key_pressed: the editor skips key events with Ctrl held.
    // Alt (Option) covers macOS, where Ctrl+arrows belong to the system.
    const combo = (code: number) =>
      and(or(pressed(KEYS.ctrl), pressed(KEYS.alt)), pressed(code));
    const wheel = (code: number, x: number, y: number, opposite: number) => {
      const target = x !== 0 ? b.scrollX : b.scrollY;
      return starts(() => [
        forever([
          waitUntil(combo(code)),
          ...(b.scrollX ? [setVar(b.scrollX, num(x))] : []),
          ...(b.scrollY ? [setVar(b.scrollY, num(y))] : []),
          ...(b.scroll ? [blk("message_cast", [b.scroll, null])] : []),
          nextFrame(),
          waitUntil(not(combo(code))),
          ...(target
            ? [when(not(combo(opposite)), [setVar(target, num(0))])]
            : []),
        ]),
      ]);
    };
    stacks.push(
      ...wheel(KEYS.up, 0, 1, KEYS.down),
      ...wheel(KEYS.down, 0, -1, KEYS.up),
    );
    if (b.scrollX) {
      stacks.push(
        ...wheel(KEYS.left, -1, 0, KEYS.right),
        ...wheel(KEYS.right, 1, 0, KEYS.left),
      );
    }
  }
  if (b.mouseLock) {
    stacks.push([onKey(KEYS.esc), ...gate(), setVar(b.mouseLock, num(0))]);
  }

  let y = 40;
  for (const stack of stacks) {
    stack[0]!.x = 40;
    stack[0]!.y = y;
    y += 60 + 32 * countBlocks(stack);
  }
  return stacks;
}

function countBlocks(stack: EntryBlock[]): number {
  return stack.reduce(
    (n, block) =>
      n + 1 + block.statements.reduce((m, inner) => m + countBlocks(inner), 0),
    0,
  );
}

/** The compat table: one data row for the short copy text and state, two copy charts. */
export function buildTable(id: string, rowKey: string) {
  return {
    id,
    name: COMPAT_TABLE_NAME,
    fields: FIELDS.slice(),
    data: [{ key: rowKey, value: ["-", 0, 0, 0, 0, 0, 0, 0, "#", "-", "-"] }],
    chart: COPY_CHARTS.map((chart) => ({ ...chart, categoryIndexes: chart.categoryIndexes.slice() })),
  };
}

/** Hidden text box carrying the script. */
export function buildObject(id: string, script: EntryBlock[][]) {
  return {
    id,
    name: COMPAT_OBJECT_NAME,
    objectType: "textBox",
    rotateMethod: "free",
    sprite: { name: COMPAT_OBJECT_NAME, pictures: [], sounds: [] },
    lock: false,
    // Object-file import renames text boxes; the text keeps the mark.
    text: COMPAT_OBJECT_NAME,
    script: JSON.stringify(script),
    entity: {
      x: 0,
      y: 0,
      regX: 0,
      regY: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      direction: 90,
      width: 20,
      height: 22,
      font: "20px Nanum Gothic",
      visible: false,
      colour: "#000000",
      text: COMPAT_OBJECT_NAME,
      textAlign: 0,
      lineBreak: false,
      bgColor: "#ffffff",
      underLine: false,
      strike: false,
      fontSize: 20,
    },
  };
}

/** Global names the template declares, with Entry's ten-character name limit in mind. */
const TEMPLATE_NAMES = [
  "$TESSVM",
  "$CLIPBOARD",
  "$M_LOCK",
  "$M_BUTTONS",
  "$DELTA_X",
  "$DELTA_Y",
  "$SCROLL_Y",
] as const;
const TEMPLATE_OBJECT_ID = "tessvm-mother";
const STATE_NAMES: Record<Exclude<StateKey, "baseline">, string> = {
  prevX: "호환 이전 x",
  prevY: "호환 이전 y",
  locked: "호환 잠금",
  justDown: "호환 방금 누름",
  low: "호환 누른 버튼",
  middle: "호환 가운데",
};

/**
 * Object-file (.eo) content for works edited without the extension. Its `$`
 * variables use the fixed ids, so importing it into a work that has them (or
 * importing it again in another scene) reuses them. Object files carry no
 * tables, so state lives in fixed-id globals (the site does not remap local
 * variable ids on upload) and the chart copy is left out.
 */
export function buildTemplate() {
  const id = (name: string) => TESSVM_VARIABLE_IDS[name]!;
  const bindings: CompatBindings = {
    tessvm: id("$TESSVM"),
    clipboard: id("$CLIPBOARD"),
    mouseLock: id("$M_LOCK"),
    mouseButtons: [id("$M_BUTTONS")],
    deltaX: id("$DELTA_X"),
    deltaY: id("$DELTA_Y"),
    scrollX: null,
    scrollY: id("$SCROLL_Y"),
    scroll: TESSVM_MESSAGE_IDS[SCROLL_MESSAGE]!,
    hideAnswer: false,
  };
  const variable = (
    name: string,
    variableId: string,
    object: string | null,
    value: number | string = 0,
  ) => ({
    name,
    id: variableId,
    visible: false,
    value,
    variableType: "variable",
    isCloud: false,
    isRealTime: false,
    cloudDate: false,
    object,
    x: 0,
    y: 0,
  });
  const state = Object.fromEntries(
    Object.keys(STATE_NAMES).map((key) => [key, STATE_ID_PREFIX + key]),
  ) as Record<StateKey, string>;
  let n = 0;
  const script = buildScript(
    bindings,
    { kind: "variables", ids: state },
    () => `t${(++n).toString(36)}`,
  );
  return {
    functions: [],
    variables: [
      ...TEMPLATE_NAMES.map((name) =>
        variable(name, id(name), null, name === "$CLIPBOARD" ? "" : 0),
      ),
      ...Object.entries(STATE_NAMES).map(([key, name]) =>
        variable(name, state[key as StateKey], null),
      ),
    ],
    messages: [
      { id: TESSVM_MESSAGE_IDS[SCROLL_MESSAGE]!, name: SCROLL_MESSAGE },
    ],
    tables: [],
    objects: [buildObject(TEMPLATE_OBJECT_ID, script)],
  };
}

// ---------------------------------------------------------------------------
//  Editor side: runs against the live `Entry` global in the /ws page.
// ---------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyEntry = any;

export interface CompatResult {
  ok: boolean;
  message: string;
  scenes?: number;
}

/** Global variable and message ids the work already has, by `$` name. */
export function bindingsOf(Entry: AnyEntry): CompatBindings {
  const VC = Entry.variableContainer;
  const globals: any[] = VC.variables_.filter((v: any) => !v.object_);
  const first = (names: readonly string[]) => {
    for (const v of globals)
      if (names.includes(v.name_)) return v.id_ as string;
    return null;
  };
  const all = (names: readonly string[]) =>
    globals.filter((v) => names.includes(v.name_)).map((v) => v.id_ as string);
  const message = VC.messages_.find((m: any) => m.name === SCROLL_MESSAGE);
  return {
    tessvm: first(COMPAT_NAMES.tessvm),
    clipboard: first(COMPAT_NAMES.clipboard),
    mouseLock: first(COMPAT_NAMES.mouseLock),
    mouseButtons: all(COMPAT_NAMES.mouseButtons),
    deltaX: first(COMPAT_NAMES.deltaX),
    deltaY: first(COMPAT_NAMES.deltaY),
    scrollX: first(COMPAT_NAMES.scrollX),
    scrollY: first(COMPAT_NAMES.scrollY),
    scroll: message ? message.id : null,
    hideAnswer: !usesAnswer(Entry),
  };
}

const ANSWER_BLOCKS = [
  "ask_and_wait",
  "get_canvas_input_value",
  "set_visible_answer",
];

/** True when an object other than a mother has a block that shows Entry's answer box. */
function usesAnswer(Entry: AnyEntry): boolean {
  return Entry.container.objects_.some(
    (o: any) =>
      !isMother(o) &&
      ANSWER_BLOCKS.some(
        (type) => o.script?.getBlockList?.(false, type)?.length,
      ),
  );
}

/** A mother, by name or, for one imported from the template (renamed by Entry), by its text. */
export const isMother = (o: any): boolean =>
  isCompatName(o.name) ||
  (o.objectType === "textBox" && isCompatName(o.entity?.getText?.() ?? o.text));
export const mothersOf = (Entry: AnyEntry): any[] =>
  Entry.container.objects_.filter(isMother);

/** Extracts the integer compat version from a mother's name or text, or null when unversioned. */
export function motherVersionOf(o: AnyEntry): number | null {
  const texts = [
    o.name,
    o.objectType === "textBox" ? (o.entity?.getText?.() ?? o.text) : null,
  ];
  for (const text of texts) {
    if (typeof text !== "string" || !isCompatName(text)) continue;
    const match = VERSION_RE.exec(text);
    if (match) return Number(match[1]);
  }
  return null;
}

/** Existing mothers older than COMPAT_VERSION (including unversioned ones). */
export const outdatedMothersOf = (Entry: AnyEntry): any[] =>
  mothersOf(Entry).filter((o) => {
    const version = motherVersionOf(o);
    return version === null || version < COMPAT_VERSION;
  });

/** Replaces outdated compat mothers with COMPAT_VERSION. Returns null when no upgrade is needed. */
export function upgradeCompat(Entry: AnyEntry): CompatResult | null {
  if (Entry.engine?.isState?.("run")) return null;
  if (!outdatedMothersOf(Entry).length) return null;
  return installCompat(Entry);
}

const REF_BLOCK_TYPES = new Set([
  "get_variable",
  "set_variable",
  "change_variable",
  "message_cast",
]);

function collectScriptRefs(script: AnyEntry, out: Set<string>): void {
  if (!script) return;
  if (typeof script.getBlockList === "function") {
    for (const block of script.getBlockList(false)) {
      if (REF_BLOCK_TYPES.has(block?.type) && typeof block.params?.[0] === "string") {
        out.add(block.params[0]);
      }
    }
    return;
  }
  const visit = (node: AnyEntry): void => {
    if (!node || typeof node !== "object") return;
    if (REF_BLOCK_TYPES.has(node.type) && typeof node.params?.[0] === "string") {
      out.add(node.params[0]);
    }
    if (Array.isArray(node.params)) {
      for (const param of node.params) visit(param);
    }
    if (Array.isArray(node.statements)) {
      for (const inner of node.statements) {
        if (Array.isArray(inner)) for (const block of inner) visit(block);
      }
    }
  };
  const stacks = typeof script === "string" ? JSON.parse(script) : script;
  if (Array.isArray(stacks)) {
    for (const stack of stacks) {
      if (Array.isArray(stack)) for (const block of stack) visit(block);
    }
  }
}

function activeBindingIds(b: CompatBindings): string[] {
  if (!hasWork(b)) return [];
  const lock = b.mouseLock && (b.deltaX || b.deltaY) ? b.mouseLock : null;
  const ids = [
    b.tessvm,
    b.clipboard,
    b.mouseLock,
    ...b.mouseButtons,
    lock ? b.deltaX : null,
    lock ? b.deltaY : null,
    b.scrollX,
    b.scrollY,
    b.scroll,
  ];
  return ids.filter((id): id is string => Boolean(id));
}

/** True when installed mothers are missing newly added bindings, scenes, or the copy table. */
export function compatNeedsRefresh(Entry: AnyEntry): boolean {
  const mothers = mothersOf(Entry);
  if (!mothers.length) return false;
  const bindings = bindingsOf(Entry);
  if (!hasWork(bindings)) return false;
  const scenes: any[] = Entry.scene?.getScenes?.() ?? [];
  if (scenes.length) {
    const covered = new Set(mothers.map((o: any) => o.scene?.id ?? o.scene));
    if (scenes.some((scene: any) => !covered.has(scene?.id ?? scene))) return true;
  }
  if (bindings.clipboard && !compatTableOf(Entry)) return true;
  const required = activeBindingIds(bindings);
  for (const mother of mothers) {
    const refs = new Set<string>();
    try {
      collectScriptRefs(mother.script, refs);
    } catch {
      return true;
    }
    if (required.some((id) => !refs.has(id))) return true;
  }
  return false;
}

export const compatTableOf = (Entry: AnyEntry): any =>
  Entry.playground.dataTable.tables.find(
    (t: any) => isCompatTableName(t.name),
  ) ?? null;

/** Variables that go with the mothers: their locals and the template's state globals. */
const ownedBy =
  (motherIds: Set<string>) =>
  (v: any): boolean =>
    motherIds.has(v.object_) || String(v.id_).startsWith(STATE_ID_PREFIX);

/** References to everything the install must leave alone. */
function snapshot(Entry: AnyEntry, motherIds: Set<string>) {
  const VC = Entry.variableContainer;
  const DT = Entry.playground.dataTable;
  return {
    objects: Entry.container.objects_
      .filter((o: any) => !isMother(o))
      .map((o: any) => [o, o.script, o.scene]),
    variables: VC.variables_
      .filter((v: any) => !ownedBy(motherIds)(v))
      .map((v: any) => [v, v.name_, v.value_]),
    lists: VC.lists_.slice(),
    messages: VC.messages_.slice(),
    functions: Object.keys(VC.functions_),
    tables: DT.tables.filter((t: any) => !isCompatTableName(t.name)),
  };
}

function sameSnapshot(
  a: ReturnType<typeof snapshot>,
  b: ReturnType<typeof snapshot>,
): string | null {
  const rows = (x: unknown[][], y: unknown[][]) =>
    x.length === y.length &&
    x.every((row, i) => row.every((cell, j) => cell === y[i]![j]));
  const flat = (x: unknown[], y: unknown[]) =>
    x.length === y.length && x.every((item, i) => item === y[i]);
  if (!rows(a.objects, b.objects)) return "오브젝트";
  if (!rows(a.variables, b.variables)) return "변수";
  if (!flat(a.lists, b.lists)) return "리스트";
  if (!flat(a.messages, b.messages)) return "신호";
  if (!flat(a.functions, b.functions)) return "함수";
  if (!flat(a.tables, b.tables)) return "테이블";
  return null;
}

function removeTable(Entry: AnyEntry, table: any): void {
  const DT = Entry.playground.dataTable;
  const index = DT.tables.indexOf(table);
  if (index >= 0) DT.removeTable(index);
}

/** Runs `change` on every scene, then puts the editor's scene and object selection back. */
function keepSelection(Entry: AnyEntry, change: () => void): void {
  const scene = Entry.scene.selectedScene;
  const object = Entry.playground.object;
  try {
    change();
  } finally {
    if (Entry.scene.selectedScene !== scene) Entry.scene.selectScene(scene);
    const keep = object && Entry.container.getObject(object.id);
    if (keep && Entry.playground.object !== keep)
      Entry.container.selectObject(keep.id);
  }
}

function dropMothers(Entry: AnyEntry): void {
  for (const object of mothersOf(Entry))
    Entry.container.removeObject(object.id, true);
  const VC = Entry.variableContainer;
  for (const v of VC.variables_.filter((v: any) =>
    String(v.id_).startsWith(STATE_ID_PREFIX),
  ))
    VC.removeVariable(v);
  Entry.container.setCurrentObjects();
  Entry.stage.sortZorder();
  Entry.container.updateListView();
}

/**
 * Adds or refreshes the compat objects and table in the open project.
 * Rolls everything back if anything outside them changed.
 */
export function installCompat(Entry: AnyEntry): CompatResult {
  if (Entry.engine?.isState?.("run"))
    return { ok: false, message: "작품을 정지한 뒤 다시 눌러 주세요." };
  const bindings = bindingsOf(Entry);
  if (!hasWork(bindings)) {
    return { ok: false, message: "호환할 $ 변수가 없습니다." };
  }
  const motherIds = new Set<string>(mothersOf(Entry).map((o: any) => o.id));
  const before = snapshot(Entry, motherIds);
  const DT = Entry.playground.dataTable;
  const oldTable = compatTableOf(Entry);
  const oldTableJson = oldTable?.toJSON?.() ?? null;
  const oldMothers = mothersOf(Entry).map((o: any) => ({
    model: o.toJSON(),
    scene: o.scene,
  }));
  const oldOwned = Entry.variableContainer.variables_
    .filter(ownedBy(motherIds))
    .map((v: any) => v.toJSON());
  const tableId = oldTable?.id ?? Entry.generateHash();
  const scenes: any[] = Entry.scene.getScenes();

  const restore = () => {
    dropMothers(Entry);
    const added = compatTableOf(Entry);
    if (added) removeTable(Entry, added);
    if (oldTableJson) DT.addSource(oldTableJson, false);
    for (const { model, scene } of oldMothers) {
      Entry.scene.selectScene(scene);
      Entry.container.addObjectFunc(model, Entry.container.objects_.length);
    }
    if (oldOwned.length) Entry.variableContainer.appendVariables(oldOwned);
  };

  try {
    keepSelection(Entry, () => {
      dropMothers(Entry);
      if (oldTable) removeTable(Entry, oldTable);
      DT.addSource(buildTable(tableId, Entry.generateHash()), false);
      for (const scene of scenes) {
        Entry.scene.selectScene(scene);
        const script = buildScript(bindings, { kind: "table", tableId }, () =>
          Entry.generateHash(),
        );
        // Bottom of the list: the editor opens on the first object, and the mother runs last each frame.
        Entry.container.addObjectFunc(
          buildObject(Entry.generateHash(), script),
          Entry.container.objects_.length,
        );
      }
    });
    for (const o of mothersOf(Entry)) motherIds.add(o.id);
    const changed = sameSnapshot(before, snapshot(Entry, motherIds));
    if (changed) throw new Error(`${changed} 이(가) 바뀌었습니다`);
    if (mothersOf(Entry).length !== scenes.length)
      throw new Error("장면마다 하나씩 들어가지 않았습니다");
  } catch (error) {
    try {
      keepSelection(Entry, restore);
    } catch {
      // Restore is best-effort; the error below is what the user sees.
    }
    return {
      ok: false,
      message: `넣지 못했습니다 (${(error as Error).message}). 작품은 그대로입니다.`,
    };
  }
  if (bindings.clipboard && bindings.hideAnswer)
    Entry.container.inputValue?.setVisible?.(false);
  DT.refreshPlayground?.();
  Entry.creationChangedEvent?.notify?.();
  return {
    ok: true,
    scenes: scenes.length,
    message: `${oldMothers.length ? "다시 넣었습니다" : "넣었습니다"}. 저장해야 적용됩니다.`,
  };
}

/** Takes the compat objects and table out again. */
export function removeCompat(Entry: AnyEntry): CompatResult {
  if (Entry.engine?.isState?.("run"))
    return { ok: false, message: "작품을 정지한 뒤 다시 눌러 주세요." };
  const count = mothersOf(Entry).length;
  const table = compatTableOf(Entry);
  if (!count && !table) return { ok: false, message: "넣은 것이 없습니다." };
  keepSelection(Entry, () => {
    dropMothers(Entry);
    if (table) removeTable(Entry, table);
  });
  Entry.playground.dataTable.refreshPlayground?.();
  Entry.creationChangedEvent?.notify?.();
  return { ok: true, message: "뺐습니다. 저장해야 적용됩니다." };
}
