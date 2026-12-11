/**
 * Compiles Tess statements to Entry blocks; one statement may expand to several blocks.
 *
 * @example
 * // `move 20 20` has no single Entry block, so it becomes move_x and move_y.
 */
import {
  ambiguousLocalError,
  compileAnyValue,
  compileBoolean,
  compileCallArguments,
  compileExpansion,
  compileValue,
  isBooleanBlock,
  resolveList,
  resolveTarget,
} from "./expression.ts";
import { requireSaveFunction, requireScaleSetter } from "./runtime.ts";
import { UNPARKABLE_BLOCKS, didYouMean, expansionBlock, orHint } from '@tess/core';
import type {
  AssignNode, Expr, ExpressionStatementNode, Identifier, IndexNode, PlaySoundNode,
  ListDeclNode, Node, ShowHideNode, Stmt, TableAddLineNode, TableRemoveLineNode,
  VarDeclNode,
} from '@tess/parser';
import type { Context } from './context.ts';
import type {
  EntryBlock, EntryParam, EntryTable, EntryVariable, ResourceRef, VariableRef,
} from './types.ts';

const STOP_TARGETS: Record<string, string> = {
  this: "thisThread", // this script only
  other: "otherThread", // this object's other scripts
  me: "thisOnly", // all scripts of this entity
  object: "thisObject", // all scripts of this object, clones included
  them: "other_objects", // all other objects
  all: "all", // whole project
};

const EFFECTS: Record<string, string> = {
  effect_color: "color",
  effect_brightness: "brightness",
  effect_alpha: "transparency",
};

const TEXT_EFFECTS: Record<string, string> = {
  text_bold: "fontBold",
  text_italic: "fontItalic",
  text_underline: "underLine",
  text_strikethrough: "strike",
};

// TTS voice, speed and pitch: Entry `set_tts_property` dropdown values
// (entryjs `src/playground/blocks/block_ai_utilize_tts.js`), accepted as raw codes or English aliases.
const TTS_SPEAKERS: Record<string, string> = {
  kyuri: "kyuri",
  female: "kyuri",
  jinho: "jinho",
  male: "jinho",
  hana: "hana",
  kind: "hana",
  dinna: "dinna",
  sweet: "dinna",
  brown: "brown",
  echo: "brown",
  minions: "minions",
  mischievous: "minions",
  sally: "sally",
  dainty: "sally",
  nsabina: "nsabina",
  nmammon: "nmammon",
  nmeow: "nmeow",
  kitty: "nmeow",
  nwoof: "nwoof",
  doggy: "nwoof",
};
// speed is + when slower, pitch + when lower, following Entry's codes
const TTS_LEVELS: Record<string, string> = {
  veryslow: "5",
  verylow: "5",
  slow: "3",
  low: "3",
  normal: "0",
  fast: "-3",
  high: "-3",
  veryfast: "-5",
  veryhigh: "-5",
  5: "5",
  3: "3",
  0: "0",
  "-3": "-3",
  "-5": "-5",
};

/** Object properties read when expanding compound assignments (+=, -=, ...). */
const READABLE_PROPERTIES: Record<string, string> = {
  x: "x",
  y: "y",
  angle: "rotation",
  way: "direction",
  size: "size",
};

/**
 * Drops nulls left by failed sub-compiles.
 *
 * @param items Entry blocks or null
 * @returns Entry blocks
 */
const blocksOf = (items: Array<EntryBlock | null>): EntryBlock[] => (
  items.filter((item): item is EntryBlock => item !== null)
);

export function compileStatements(statements: Stmt[], ctx: Context): EntryBlock[] {
  const blocks: EntryBlock[] = [];
  for (const statement of statements)
    for (const block of compileStatement(statement, ctx)) blocks.push(block);
  return blocks;
}

export function compileStatement(node: Stmt, ctx: Context): EntryBlock[] {
  // Every block made while compiling this statement (nested values and conditions too) gets its
  // source location, for tracing runtime panics.
  const previousNode = ctx.currentNode;
  ctx.currentNode = node;
  // Failed sub-compiles may yield null, so always normalise to an array.
  const blocks = compile(node, ctx) ?? [];
  ctx.currentNode = previousNode;
  ctx.applyComment(node, blocks[0] ?? null);
  return blocks;
}

function compile(node: Stmt, ctx: Context): EntryBlock[] | null {
  const one = (block: EntryBlock | null) => (block ? [block] : []);

  switch (node.type) {
    // --- control flow ---------------------------------------------------------
    case "If": {
      const test = compileBoolean(node.test, ctx);
      if (!test) return [];
      if (!node.alternate) {
        return one(
          ctx.block(
            "_if",
            [test, null],
            [compileStatements(node.consequent, ctx)],
          ),
        );
      }
      return one(
        ctx.block(
          "if_else",
          [test, null, null],
          [
            compileStatements(node.consequent, ctx),
            compileStatements(node.alternate, ctx),
          ],
        ),
      );
    }

    case "Repeat": {
      const count = compileValue(node.count, ctx);
      return (
        count &&
        one(
          ctx.block(
            "repeat_basic",
            [count, null],
            [compileStatements(node.body, ctx)],
          ),
        )
      );
    }

    case "Forever":
      return one(
        ctx.block(
          "repeat_inf",
          [null, null],
          [compileStatements(node.body, ctx)],
        ),
      );

    case "While":
    case "Until": {
      // `while true:` maps to Entry's repeat forever.
      if (
        node.type === "While" &&
        node.test.type === "Boolean" &&
        node.test.value === true
      ) {
        return one(
          ctx.block(
            "repeat_inf",
            [null, null],
            [compileStatements(node.body, ctx)],
          ),
        );
      }
      const test = compileBoolean(node.test, ctx);
      const mode = node.type === "While" ? "while" : "until";
      return (
        test &&
        one(
          ctx.block(
            "repeat_while_true",
            [test, mode, null],
            [compileStatements(node.body, ctx)],
          ),
        )
      );
    }

    case "Wait": {
      // A value gives wait N seconds, a judgement wait until; the block before get_boolean_value wrapping decides.
      // `wait do(...)` is a judgement: the statements run every frame, forever.
      const value = node.value.type === "Do"
        ? compileBoolean(node.value, ctx)
        : compileAnyValue(node.value, ctx);
      if (!value) return [];
      return one(
        isBooleanBlock(value)
          ? ctx.block("wait_until_true", [value, null])
          : ctx.block("wait_second", [value, null]),
      );
    }

    case "Break":
      return one(ctx.block("stop_repeat", [null]));
    case "Continue":
      return one(ctx.block("continue_repeat", [null]));
    // `skip` reads `continue_repeat` from a boolean slot, which restarts the
    // loop without giving up the frame that a plain `continue_repeat` costs.
    case "Skip":
      return one(
        ctx.block("wait_until_true", [
          ctx.block("boolean_not", [null, ctx.block("continue_repeat", [null]), null]),
          null,
        ]),
      );
    case "Restart":
      return one(ctx.block("restart_project", [null]));
    case "Stop":
      return one(ctx.block("stop_object", [STOP_TARGETS[node.target], null]));

    // `작품 정지하기`: unlike `stop all`, which ends scripts, this stops the runner.
    case "StopProject":
      return one(ctx.block("stop_run", [null]));

    case "Return":
      return blocksOf([
        ctx.error(node, "return 은 함수의 마지막 문장에서만 쓸 수 있습니다."),
      ]);

    // --- signals, clones, scenes ----------------------------------------------
    case "Send": {
      if (node.signal.type !== "String") {
        return blocksOf([
          ctx.error(
            node,
            '신호 이름은 "게임 시작" 처럼 문자열로 직접 적어야 합니다.',
          ),
        ]);
      }
      const id = ctx.messageId(node.signal.value);
      if (node.now) {
        if (node.wait) {
          return blocksOf([
            ctx.error(node, "now 는 send 에만 붙일 수 있습니다 (call 은 이미 그 자리에서 보냅니다)."),
          ]);
        }
        // Entry reads a value slot through a fresh scope: the message is raised
        // on the spot and the returned scope reads as true, so nothing waits.
        return one(
          ctx.block("wait_until_true", [
            ctx.block("message_cast_wait", [id, null]),
            null,
          ]),
        );
      }
      return one(
        ctx.block(node.wait ? "message_cast_wait" : "message_cast", [id, null]),
      );
    }

    case "Clone": {
      const target =
        node.target === null
          ? "self"
          : resolveTarget(node.target, ctx, { self: true });
      return target === null ? [] : one(ctx.block("create_clone", [target, null]));
    }

    case "DeleteClone":
      return one(ctx.block("delete_clone", [null]));
    case "DeleteClones":
      return one(ctx.block("remove_all_clones", [null]));

    case "Jump": {
      if (node.target === "next")
        return one(ctx.block("start_neighbor_scene", ["next", null]));
      if (node.target === "back")
        return one(ctx.block("start_neighbor_scene", ["prev", null]));
      if (typeof node.target === "string" || node.target.type !== "String") {
        return blocksOf([
          ctx.error(node, "장면 이름은 문자열로 직접 적어야 합니다."),
        ]);
      }
      const scene = ctx.sceneByName.get(node.target.value);
      if (!scene)
        return blocksOf([
          ctx.error(node, `'${node.target.value}' 이라는 장면이 없습니다.${didYouMean(node.target.value, ctx.sceneByName.keys())}`),
        ]);
      return one(ctx.block("start_scene", [scene.id, null]));
    }

    // --- movement -------------------------------------------------------------
    case "Forward": {
      const distance = compileValue(node.distance, ctx);
      if (!distance) return [];
      if (!node.angle)
        return one(ctx.block("move_direction", [distance, null]));
      const angle = compileAngle(node.angle, ctx);
      return angle && one(ctx.block("move_to_angle", [angle, distance, null]));
    }

    case "Bounce":
      return one(ctx.block("bounce_wall", [null]));

    case "Move": {
      const x = compileValue(node.x, ctx);
      const y = compileValue(node.y, ctx);
      if (!x || !y) return [];
      if (node.duration) {
        const duration = compileValue(node.duration, ctx);
        return (
          duration && one(ctx.block("move_xy_time", [duration, x, y, null]))
        );
      }
      // Entry has no block moving x and y relatively at once, so it expands to two blocks.
      return [ctx.block("move_x", [x, null]), ctx.block("move_y", [y, null])];
    }

    case "Go": {
      if (node.target) {
        const target = resolveTarget(node.target, ctx, { self: true });
        if (!target) return [];
        if (!node.duration) return one(ctx.block("locate", [target, null]));
        const duration = compileValue(node.duration, ctx);
        return (
          duration &&
          one(ctx.block("locate_object_time", [duration, target, null]))
        );
      }
      const x = compileValue(node.x, ctx);
      const y = compileValue(node.y, ctx);
      if (!x || !y) return [];
      if (!node.duration) return one(ctx.block("locate_xy", [x, y, null]));
      const duration = compileValue(node.duration, ctx);
      return (
        duration && one(ctx.block("locate_xy_time", [duration, x, y, null]))
      );
    }

    case "Turn":
    case "Steer": {
      const angle = compileAngle(node.angle, ctx);
      if (!angle) return [];
      const isShape = node.type === "Turn";
      if (!node.duration) {
        return one(
          ctx.block(isShape ? "rotate_relative" : "direction_relative", [
            angle,
            null,
          ]),
        );
      }
      const duration = compileValue(node.duration, ctx);
      if (!duration) return [];
      return one(
        isShape
          ? ctx.block("rotate_by_time", [duration, angle, null])
          : ctx.block("direction_relative_duration", [duration, angle, null]),
      );
    }

    case "Look": {
      const target = resolveTarget(node.target, ctx, {});
      return target === null ? [] : one(ctx.block("see_angle_object", [target, null]));
    }

    // --- looks and speech -----------------------------------------------------
    case "Show":
    case "Hide":
      return compileVisibility(node, ctx);

    case "CostumeStep":
      return one(ctx.block("change_to_next_shape", [node.direction, null]));

    case "Say":
    case "Think": {
      const message = compileValue(node.message, ctx);
      if (!message) return [];
      const mode = node.type === "Say" ? "speak" : "think";
      if (!node.duration)
        return one(ctx.block("dialog", [message, mode, null]));
      const duration = compileValue(node.duration, ctx);
      return (
        duration &&
        one(ctx.block("dialog_time", [message, duration, mode, null]))
      );
    }

    // Entry's flip_x flips vertically and flip_y horizontally (names swapped).
    case "Flip":
      return one(ctx.block(node.axis === "x" ? "flip_y" : "flip_x", [null]));

    case "Order":
      return one(
        ctx.block("change_object_index", [
          ({ first: "FRONT", front: "FORWARD", back: "BACKWARD", last: "BACK" } as Record<string, string>)[
            node.to
          ]!,
          null,
        ]),
      );
    case "ResetSize":
      return one(ctx.block("reset_scale_size", [null]));
    case "Clear":
      return compileClear(node, ctx);

    // --- text boxes -----------------------------------------------------------
    case "TextWrite": {
      const value = compileValue(node.value, ctx);
      const types: Record<string, string> = {
        write: "text_write",
        append: "text_append",
        prepend: "text_prepend",
      };
      return value && one(ctx.block(types[node.mode]!, [value, null]));
    }

    // --- brush ----------------------------------------------------------------
    case "StartDraw":
      return one(ctx.block("start_drawing", [null]));
    case "StopDraw":
      return one(ctx.block("stop_drawing", [null]));
    case "StartFill":
      return one(ctx.block("start_fill", [null]));
    case "StopFill":
      return one(ctx.block("stop_fill", [null]));
    case "Stamp":
      return one(ctx.block("brush_stamp", [null]));

    // --- timer ----------------------------------------------------------------
    case "StartTimer":
      return one(timerAction("START", ctx));
    case "StopTimer":
      return one(timerAction("STOP", ctx));
    case "ResetTimer":
      return one(timerAction("RESET", ctx));

    // --- sound ----------------------------------------------------------------
    case "PlaySound":
      return compilePlaySound(node, ctx);
    case "PlayBgm": {
      const sound = resolveSound(node.name, ctx);
      return sound === null ? [] : one(ctx.block("play_bgm", [sound, null]));
    }
    case "StopBgm":
      return one(ctx.block("stop_bgm", [null]));
    case "StopSound":
      return one(
        ctx.block("sound_silent_all", [
          node.target === "this" ? "thisOnly" : "all",
          null,
        ]),
      );

    // --- TTS read aloud (addendum) --------------------------------------------
    case "Read": {
      const message = compileValue(node.value, ctx);
      if (!message) return [];
      ctx.aiUtilizeBlocks.add('tts');
      return one(
        ctx.block(node.wait ? "read_text_wait_with_block" : "read_text", [
          message,
          null,
        ]),
      );
    }

    case "TtsSetting": {
      const speaker = ttsOption(TTS_SPEAKERS, node.voice, "목소리", ctx);
      const speed = ttsOption(TTS_LEVELS, node.speed, "속도", ctx);
      const pitch = ttsOption(TTS_LEVELS, node.pitch, "음높이", ctx);
      if (speaker === null || speed === null || pitch === null) return [];
      ctx.aiUtilizeBlocks.add('tts');
      return one(ctx.block("set_tts_property", [speaker, speed, pitch, null]));
    }

    // --- data -----------------------------------------------------------------
    case "Ask": {
      const question = compileValue(node.question, ctx);
      return question && one(ctx.block("ask_and_wait", [question, null]));
    }

    case "ListAdd": {
      const list = requireList(node.list, ctx);
      const value = compileValue(node.value, ctx);
      return (
        list &&
        value &&
        one(ctx.block("add_value_to_list", [value, list.id, null]))
      );
    }

    case "ListInsert": {
      const list = requireList(node.list, ctx);
      const value = compileValue(node.value, ctx);
      const index = compileValue(node.index, ctx);
      return (
        list &&
        value &&
        index &&
        one(ctx.block("insert_value_to_list", [value, list.id, index, null]))
      );
    }

    case "ListRemove": {
      const list = requireList(node.list, ctx);
      const index = compileValue(node.index, ctx);
      return (
        list &&
        index &&
        one(ctx.block("remove_value_from_list", [index, list.id, null]))
      );
    }

    case "TableAddLine":
    case "TableInsertLine":
    case "TableRemoveLine":
      return compileTableLine(node, ctx);

    case "TableSave": {
      const table = requireTable(node.table as Identifier, ctx);
      return table ? one(ctx.block("save_current_table", [table.id, null])) : [];
    }

    // Saving is calling the empty function the save manager intercepts (runtime.ts).
    case "StoreSave": {
      const fn = requireSaveFunction(node.async, ctx);
      return one(ctx.block(`func_${fn.id}`, [null]));
    }

    case "VarDecl":
    case "ListDecl":
      return compileDeclaration(node, ctx);

    case "Assign":
      return compileAssign(node, ctx);
    case "ExpressionStatement":
      return compileCallStatement(node, ctx);
    case "Bundle": {
      // One empty `_if` carries every statement in its judgement slot.
      const chain = compileParked(node.body, "boolean", ctx);
      return chain ? one(ctx.block("_if", [chain, null], [[]])) : [];
    }

    default:
      return blocksOf([
        ctx.error(
          node,
          `'${node.type}' 문장은 아직 엔트리 블록으로 바꿀 수 없습니다.`,
        ),
      ]);
  }
}

// ---------------------------------------------------------------------------
//  Statements in value slots
// ---------------------------------------------------------------------------

/**
 * Compiles `do(...)` statements to a `function_field_*` chain: `PARAM` holds a
 * statement and `NEXT` the rest. Entry runs each while reading the slot, which reads `undefined`.
 */
export function compileParked(
  body: Stmt[],
  shape: "string" | "boolean",
  ctx: Context,
): EntryBlock | null {
  const type = shape === "boolean" ? "function_field_boolean" : "function_field_string";
  const blocks: EntryBlock[] = [];
  for (const statement of body) {
    if (statement.type === "Bundle") {
      const inner = compileParked(statement.body, shape, ctx);
      if (inner) blocks.push(...chainItems(inner));
      continue;
    }
    for (const block of compileStatement(statement, ctx)) {
      if (block.statements.length > 0 || UNPARKABLE_BLOCKS.has(block.type)) {
        ctx.error(
          statement,
          "do(...) 안에는 기다리거나 흐름을 바꾸는 문장(if·반복·wait·… 초 동안·멈추기 등)을 쓸 수 없습니다. "
          + "엔트리는 값 칸에서 그 블록을 시작만 하고 끝까지 돌리지 않습니다.",
        );
        return null;
      }
      blocks.push(block);
    }
  }
  let next: EntryBlock | null = null;
  for (let at = blocks.length - 1; at >= 0; at -= 1) next = ctx.block(type, [blocks[at]!, next]);
  return next ?? ctx.block(type, [null, null]);
}

/** The statements of a `function_field_*` chain, in order. */
function chainItems(chain: EntryBlock): EntryBlock[] {
  const items: EntryBlock[] = [];
  for (let node: EntryParam = chain; isFieldBlock(node); node = node.params[1] ?? null) {
    const inner = node.params[0];
    if (inner && typeof inner === "object") items.push(inner as EntryBlock);
  }
  return items;
}

function isFieldBlock(node: EntryParam): node is EntryBlock {
  return !!node && typeof node === "object"
    && ((node as EntryBlock).type === "function_field_string" || (node as EntryBlock).type === "function_field_boolean");
}

// ---------------------------------------------------------------------------
//  Helper compilers
// ---------------------------------------------------------------------------
function timerAction(action: string, ctx: Context): EntryBlock {
  return ctx.block("choose_project_timer_action", [null, action, null, null]);
}

/**
 * Compiles an angle for rotation blocks, which take Entry's angle literal block.
 *
 * @param node angle expression
 * @param ctx compile context
 * @returns Entry block, or null
 *
 * @example
 * const angleBlock = compileAngle(node, ctx);
 */
function compileAngle(node: Expr, ctx: Context): EntryBlock | null {
  if (node.type === "Number") return ctx.angle(node.value);
  if (
    node.type === "Unary" &&
    node.operator === "-" &&
    node.argument.type === "Number"
  ) {
    return ctx.angle(-node.argument.value);
  }
  return compileValue(node, ctx);
}

function compileClear(node: Stmt & { target: string }, ctx: Context): EntryBlock[] {
  const types: Record<string, string> = {
    effects: "erase_all_effects",
    bubble: "remove_dialog",
    draw: "brush_erase_all",
    text: "text_flush",
  };
  return [ctx.block(types[node.target]!, [null])];
}

function compileVisibility(node: ShowHideNode, ctx: Context): EntryBlock[] {
  const showing = node.type === "Show";
  // `hide chart` closes whichever table or chart window is open.
  if ((node.target as Identifier | null)?.name === "chart" && !ctx.lookupVariable("chart")) {
    if (showing) {
      return blocksOf([ctx.error(node, "show chart 는 없습니다. 'show 테이블 chart 1' 처럼 어떤 테이블의 차트인지 적으세요.")]);
    }
    return [ctx.block("close_table_chart", [null])];
  }

  const target = node.target as Identifier | null;
  const table = target && ctx.tableByName.get(target.name);
  if (table) return compileTableWindow(node, table, showing, ctx);

  if (!target) return [ctx.block(showing ? "show" : "hide", [null])];

  const { name } = target;
  if (name === "timer") {
    return [
      ctx.block("set_visible_project_timer", [
        null,
        showing ? "SHOW" : "HIDE",
        null,
        null,
      ]),
    ];
  }
  if (name === "answer") {
    return [ctx.block("set_visible_answer", [showing ? "SHOW" : "HIDE", null])];
  }

  const found = ctx.lookupVariable(name);
  if (found?.kind === "ambiguousLocal") {
    return blocksOf([ambiguousLocalError(node, found, ctx)]);
  }
  if (found?.kind !== "variable") {
    return blocksOf([
      ctx.error(
        node,
        `'${name}' 은(는) 무대에 표시할 수 있는 변수나 리스트가 아닙니다.`,
      ),
    ]);
  }
  const isList = found.entry.variableType === "list";
  const type = isList
    ? showing
      ? "show_list"
      : "hide_list"
    : showing
      ? "show_variable"
      : "hide_variable";
  return [ctx.block(type, [found.entry.id, null])];
}

// ---------------------------------------------------------------------------
//  Tables (Entry data analysis blocks)
// ---------------------------------------------------------------------------
/**
 * Compiles showing and hiding table windows: `show 표`, `show 표 for N`, `show 표 chart N`, `hide 표`.
 *
 * @param node show/hide node
 * @param table target table
 * @param showing true to show, false to hide
 * @param ctx compile context
 * @returns Entry blocks
 */
function compileTableWindow(
  node: ShowHideNode,
  table: EntryTable,
  showing: boolean,
  ctx: Context,
): EntryBlock[] {
  if (!showing) return [ctx.block("close_table_chart", [null])];
  if (node.seconds) {
    const seconds = compileValue(node.seconds, ctx);
    return seconds ? [ctx.block("open_table_wait", [table.id, seconds, null])] : [];
  }
  if (node.chart) {
    const chart = literalIndex(node.chart, ctx);
    return chart === null ? [] : [ctx.block("open_table_chart", [table.id, chart, null])];
  }
  return [ctx.block("open_table", [table.id, "0", null])];
}

/**
 * Chart number; a dropdown field in Entry, so it must be a compile-time value.
 *
 * @param node chart number expression
 * @param ctx compile context
 * @returns chart number text, or null when invalid
 */
function literalIndex(node: Expr, ctx: Context): string | null {
  if (node.type === "Number") return String(node.value - 1);
  if (node.type === "String") return node.value;
  return ctx.error(node, "차트 번호는 숫자로 직접 적어야 합니다.");
}

/**
 * The table a statement names, or an error when it is not a table.
 *
 * @param node table identifier
 * @param ctx compile context
 * @returns table, or null
 */
function requireTable(node: Identifier, ctx: Context): EntryTable | null {
  const table = ctx.tableByName.get(node.name);
  if (table) return table;
  return ctx.error(
    node,
    `'${node.name}' 은(는) 테이블이 아닙니다.${didYouMean(node.name, ctx.tableByName.keys())}`,
  );
}

function compileTableLine(node: TableAddLineNode | TableRemoveLineNode, ctx: Context): EntryBlock[] {
  const table = requireTable(node.table as Identifier, ctx);
  if (!table) return [];
  const property = node.line === "row" ? "ROW" : "COL";

  if (node.type === "TableAddLine") {
    return [ctx.block("append_row_to_table", [table.id, property, null])];
  }
  const index = compileValue(node.index, ctx);
  if (!index) return [];
  const type = node.type === "TableInsertLine" ? "insert_row_to_table" : "delete_row_from_table";
  return [ctx.block(type, [table.id, index, property, null])];
}

/** `표[행, "열"] = 값` and `표["B2"] = 값`. */
function compileTableAssign(node: AssignNode, table: EntryTable, ctx: Context): EntryBlock[] {
  const target = node.target as IndexNode;
  const value = compileValue(node.value, ctx);
  if (!value) return [];
  if (!target.column) {
    const cell = compileValue(target.index, ctx);
    return cell ? [ctx.block("set_value_from_cell", [table.id, cell, value, null])] : [];
  }
  const row = compileValue(target.index, ctx);
  const column = compileValue(target.column, ctx);
  if (!row || !column) return [];
  return [ctx.block("set_value_from_table", [table.id, row, column, value, null])];
}

function compilePlaySound(node: PlaySoundNode, ctx: Context): EntryBlock[] {
  const sound = resolveSound(node.name, ctx);
  if (!sound) return [];
  const { wait } = node;

  if (node.from) {
    const from = compileValue(node.from, ctx);
    const to = compileValue(node.to, ctx);
    if (!from || !to) return [];
    return [
      ctx.block(wait ? "sound_from_to_and_wait" : "sound_from_to", [
        sound,
        from,
        to,
        null,
      ]),
    ];
  }
  if (node.duration) {
    const duration = compileValue(node.duration, ctx);
    if (!duration) return [];
    const type = wait
      ? "sound_something_second_wait_with_block"
      : "sound_something_second_with_block";
    return [ctx.block(type, [sound, duration, null])];
  }
  const type = wait
    ? "sound_something_wait_with_block"
    : "sound_something_with_block";
  return [ctx.block(type, [sound, null])];
}

/**
 * Sound name -> get_sounds block. String literals are checked against this object's sounds to catch
 * typos; computed values pass through, since Entry resolves them at run time by id, then name, then index.
 */
/**
 * A costume/sound name Tess cannot tie to one resource, left as the plain
 * string it already is. Entry matches such a value against the resources of
 * whichever object runs the block — by id, then name, then position — so no
 * one object's id is the right answer, and a name that matches nothing here
 * may still be the id of a resource the work no longer carries. Neither can be
 * settled before the block runs, so both are notices.
 */
function byNameAtRuntime(
  node: Expr & { value: string },
  ctx: Context,
  found: ResourceRef | null,
  kind: 'pictures' | 'sounds',
): EntryBlock | null {
  if (found) return compileValue(node, ctx);
  const isPicture = kind === 'pictures';
  const shelf = isPicture ? ctx.object?.pictures : ctx.object?.sounds;
  const label = isPicture ? '모양을' : '소리를';
  const declare = isPicture ? 'costume' : 'sound';
  ctx.notice(
    node,
    `'${node.value}' ${label} ${ctx.object ? '이 오브젝트에서' : '어느 오브젝트에서도'} 찾지 못했습니다. `
    + `실행할 때 이름으로 찾습니다.${orHint(node.value, shelf?.keys() ?? [], `${declare} ${node.value} "파일명" 으로 먼저 등록하세요.`)}`,
  );
  return compileValue(node, ctx);
}

function resolveSound(node: Expr, ctx: Context): EntryParam {
  if (node.type === "String") {
    const sound = ctx.object?.sounds.get(node.value);
    if (sound) return ctx.block("get_sounds", [sound.id]);
    // Not one of this object's sound names, but exactly a real id pinned by force id (see 1.4): pass it
    // through, as Entry resolves ids first and the id then names that sound from any object.
    if (ctx.forcedResourceIds.has(node.value)) return node.value;
    // Global functions have no owner object; if only one object has this name, it refers to that sound,
    // as with object locals.
    const found = ctx.object ? null : ctx.lookupObjectResource('sounds', node.value);
    if (found?.kind === 'found') return ctx.block("get_sounds", [found.asset.id]);
    return byNameAtRuntime(node, ctx, found, 'sounds');
  }
  return compileValue(node, ctx);
}

/** Costume name -> get_pictures block (computed values pass through, as in resolveSound). */
function resolvePicture(node: Expr, ctx: Context): EntryParam {
  if (node.type === "String") {
    const picture = ctx.object?.pictures.get(node.value);
    if (picture) return ctx.block("get_pictures", [picture.id]);
    if (ctx.forcedResourceIds.has(node.value)) return node.value;
    const found = ctx.object ? null : ctx.lookupObjectResource('pictures', node.value);
    if (found?.kind === 'found') return ctx.block("get_pictures", [found.asset.id]);
    return byNameAtRuntime(node, ctx, found, 'pictures');
  }
  return compileValue(node, ctx);
}

function requireList(node: Expr, ctx: Context): EntryVariable | null {
  const list = resolveList(node, ctx);
  const label = node.type === 'Identifier' ? node.name : '';
  return list ?? ctx.error(node, `'${label}' 은(는) 리스트가 아닙니다.`);
}

// ---------------------------------------------------------------------------
//  Declarations and assignment
// ---------------------------------------------------------------------------
function compileDeclaration(node: VarDeclNode | ListDeclNode, ctx: Context): EntryBlock[] {
  // Declarations were collected beforehand; only initial assignments are made here.
  if (node.type === "ListDecl") {
    const found = ctx.lookupVariable(node.name);
    if (found?.kind !== "variable") return [];
    return []; // list initial values go into the variable entry's array
  }
  return compileAssign(
    {
      type: "Assign",
      operator: "=",
      target: { type: "Identifier", name: node.name, loc: node.loc },
      value: node.value,
      loc: node.loc,
    },
    ctx,
  );
}

function compileAssign(node: AssignNode, ctx: Context): EntryBlock[] {
  if (node.target.type === "Index") return compileListElementAssign(node, ctx);

  const name = node.target.name;
  const found = ctx.lookupVariable(name);
  if (found) return compileVariableAssign(node, found, ctx);
  return compilePropertyAssign(node, name, ctx);
}

function compileVariableAssign(node: AssignNode, found: VariableRef, ctx: Context): EntryBlock[] {
  const { operator } = node;

  if (found.kind === "ambiguousLocal") {
    return blocksOf([ambiguousLocalError(node, found, ctx)]);
  }

  if (found.kind === "param") {
    return blocksOf([
      ctx.error(
        node,
        `함수 매개변수 '${found.name}' 에는 값을 대입할 수 없습니다.`,
      ),
    ]);
  }

  const read = () =>
    found.kind === "funcLocal"
      ? ctx.block("get_func_variable", [found.id, null])
      : ctx.block("get_variable", [found.entry.id, null]);
  const write = (value: EntryParam) =>
    found.kind === "funcLocal"
      ? ctx.block("set_func_variable", [found.id, value, null])
      : ctx.block("set_variable", [found.entry.id, value, null]);

  if (operator === "=") {
    const value = compileValue(node.value, ctx);
    return value ? [write(value)] : [];
  }

  if (operator === "+=" && found.kind === "variable") {
    const value = compileValue(node.value, ctx);
    return value
      ? [ctx.block("change_variable", [found.entry.id, value, null])]
      : [];
  }

  const combined = combine(read(), operator, node.value, ctx);
  return combined ? [write(combined)] : [];
}

function compileListElementAssign(node: AssignNode, ctx: Context): EntryBlock[] {
  const target = node.target as IndexNode;
  const table = target.target.type === "Identifier"
    && ctx.tableByName.get(target.target.name);
  if (table) {
    if (node.operator !== "=") {
      return blocksOf([ctx.error(node, `테이블 칸에는 '=' 로만 값을 넣을 수 있습니다.`)]);
    }
    return compileTableAssign(node, table, ctx);
  }
  if (target.column) {
    const label = target.target.type === "Identifier" ? target.target.name : "";
    return blocksOf([ctx.error(node, `'${label}' 은(는) 테이블이 아니라서 [행, 열] 로 쓸 수 없습니다.`)]);
  }
  const list = requireList(target.target, ctx);
  const index = compileValue(target.index, ctx);
  if (!list || !index) return [];

  if (node.operator === "=") {
    const value = compileValue(node.value, ctx);
    return value
      ? [ctx.block("change_value_list_index", [list.id, index, value, null])]
      : [];
  }

  const current = ctx.block("value_of_index_from_list", [
    null,
    list.id,
    null,
    compileValue(target.index, ctx),
    null,
  ]);
  const combined = combine(current, node.operator, node.value, ctx);
  return combined
    ? [ctx.block("change_value_list_index", [list.id, index, combined, null])]
    : [];
}

/** Expands `target op= value` into `target op value`. */
function combine(
  current: EntryParam,
  operator: string,
  valueNode: Expr,
  ctx: Context,
): EntryBlock | null {
  const value = compileValue(valueNode, ctx);
  if (!value) return null;
  const arithmetic: Record<string, string> = {
    "+=": "PLUS",
    "-=": "MINUS",
    "*=": "MULTI",
    "/=": "DIVIDE",
  };
  if (arithmetic[operator])
    return ctx.block("calc_basic", [current, arithmetic[operator]!, value]);
  if (operator === "%=")
    return ctx.block("quotient_and_mod", [
      null,
      current,
      null,
      value,
      null,
      "MOD",
    ]);
  if (operator === "**=") {
    if (valueNode.type === "Number" && valueNode.value === 2) {
      return ctx.block("calc_operation", [null, current, null, "square"]);
    }
    if (valueNode.type === "Number" && valueNode.value === 0.5) {
      return ctx.block("calc_operation", [null, current, null, "root"]);
    }
    return ctx.error(
      valueNode,
      "엔트리에서 **= 은 2(제곱) 또는 0.5(제곱근)만 쓸 수 있습니다.",
    );
  }
  return ctx.error(
    valueNode,
    `연산자 '${operator}' 를 엔트리 블록으로 바꿀 수 없습니다.`,
  );
}

/** Object property assignment. */
function compilePropertyAssign(node: AssignNode, name: string, ctx: Context): EntryBlock[] {
  const { operator } = node;
  const relative = operator === "+=" || operator === "-=";
  const negate = operator === "-=";

  const value = () => {
    const compiled = compileValue(node.value, ctx);
    if (!compiled || !negate) return compiled;
    if (node.value.type === "Number") return ctx.number(-node.value.value);
    return ctx.block("calc_basic", [ctx.number(0), "MINUS", compiled]);
  };
  const angleValue = () => {
    if (!negate) return compileAngle(node.value, ctx);
    if (node.value.type === "Number") return ctx.angle(-node.value.value);
    const compiled = compileValue(node.value, ctx);
    return (
      compiled && ctx.block("calc_basic", [ctx.number(0), "MINUS", compiled])
    );
  };
  const simple = (setType: string, addType: string, make = value) => {
    if (operator === "=") {
      const compiled = make();
      return compiled ? [ctx.block(setType, [compiled, null])] : [];
    }
    if (relative && addType) {
      const compiled = make();
      return compiled ? [ctx.block(addType, [compiled, null])] : [];
    }
    return readModifyWrite(name, setType, node, ctx);
  };

  switch (name) {
    case "x":
      return simple("locate_x", "move_x");
    case "y":
      return simple("locate_y", "move_y");
    case "size":
      return simple("set_scale_size", "change_scale_size");
    case "angle":
      return simple("rotate_absolute", "rotate_relative", angleValue);
    case "way":
      return simple("direction_absolute", "direction_relative", angleValue);

    case "scale_x":
    case "scale_y": {
      if (relative) {
        const compiled = value();
        const dimension = name === "scale_x" ? "WIDTH" : "HEIGHT";
        return compiled
          ? [ctx.block("stretch_scale_size", [dimension, compiled, null])]
          : [];
      }
      if (operator !== "=") {
        return blocksOf([
          ctx.error(node, `${name} 에는 = 과 +=, -= 만 쓸 수 있습니다.`),
        ]);
      }
      // Entry has no block that sets one axis's ratio; a compiler-generated function measures and fits it.
      if (ctx.funcScope) {
        return blocksOf([
          ctx.error(
            node,
            `${name} 을(를) 정하는 일은 함수 안에서 할 수 없습니다. 오브젝트마다 시작 배율이 다르기 때문입니다.`,
          ),
        ]);
      }
      const compiled = compileValue(node.value, ctx);
      if (!compiled) return [];
      const setter = requireScaleSetter(name, ctx);
      return [
        ctx.block(`func_${setter.id}`, [
          compiled,
          ctx.number(originScale(name, ctx)),
          null,
        ]),
      ];
    }

    case "costume": {
      if (operator !== "=")
        return blocksOf([ctx.error(node, "costume 은 = 로만 바꿀 수 있습니다.")]);
      const picture = resolvePicture(node.value, ctx);
      return picture
        ? [ctx.block("change_to_some_shape", [picture, null])]
        : [];
    }

    case "effect_color":
    case "effect_brightness":
    case "effect_alpha": {
      const effect = EFFECTS[name];
      const compiled = value();
      if (!compiled) return [];
      if (operator === "=")
        return [ctx.block("change_effect_amount", [effect, compiled, null])];
      if (relative)
        return [ctx.block("add_effect_amount", [effect, compiled, null])];
      return blocksOf([
        ctx.error(node, `효과 값에는 = 과 +=, -= 만 쓸 수 있습니다.`),
      ]);
    }

    case "draw_color":
    case "fill_color": {
      if (operator !== "=")
        return blocksOf([
          ctx.error(node, `${name} 은(는) = 로만 정할 수 있습니다.`),
        ]);
      if (node.value.type === "Call" && node.value.callee === "random_color") {
        if (name === "fill_color") {
          return blocksOf([
            ctx.error(node, "엔트리에는 무작위 채우기 색 블록이 없습니다."),
          ]);
        }
        return [ctx.block("set_random_color", [null])];
      }
      const compiled = compileColor(node.value, ctx);
      if (compiled === "transparent")
        return blocksOf([rejectRuntimeTransparent(name, node, ctx)]);
      const type = name === "draw_color" ? "set_color" : "set_fill_color";
      return compiled ? [ctx.block(type, [compiled, null])] : [];
    }

    case "draw_width":
      return simple("set_thickness", "change_thickness");
    case "draw_alpha":
      return simple("set_brush_tranparency", "change_brush_transparency");
    case "sound_volume":
      return simple("sound_volume_set", "sound_volume_change");
    case "sound_speed":
      return simple("sound_speed_set", "sound_speed_change");

    // --- text boxes -----------------------------------------------------------
    case "text_content": {
      if (operator !== "=")
        return blocksOf([
          ctx.error(
            node,
            "text_content 는 = 로만 바꿀 수 있습니다. 이어 붙이려면 append 를 쓰세요.",
          ),
        ]);
      const compiled = value();
      return compiled ? [ctx.block("text_write", [compiled, null])] : [];
    }

    case "font": {
      if (node.value.type !== "String")
        return blocksOf([ctx.error(node, "글씨체는 문자열로 적어야 합니다.")]);
      return [ctx.block("text_change_font", [node.value.value, null])];
    }

    case "font_color":
    case "bg_color": {
      const compiled = compileColor(node.value, ctx);
      if (compiled === "transparent")
        return blocksOf([rejectRuntimeTransparent(name, node, ctx)]);
      const type =
        name === "font_color"
          ? "text_change_font_color"
          : "text_change_bg_color";
      return compiled ? [ctx.block(type, [compiled, null])] : [];
    }

    case "text_bold":
    case "text_italic":
    case "text_underline":
    case "text_strikethrough": {
      if (node.value.type !== "Boolean") {
        return blocksOf([
          ctx.error(node, `${name} 에는 true 또는 false 만 쓸 수 있습니다.`),
        ]);
      }
      const mode = node.value.value ? "on" : "off";
      return [
        ctx.block("text_change_effect", [TEXT_EFFECTS[name], mode, null]),
      ];
    }

    default:
      return blocksOf([
        ctx.error(
          node,
          `선언되지 않은 이름 '${name}' 에 값을 대입했습니다.`
          + orHint(name, ctx.knownNames(), 'var 로 먼저 선언하세요.'),
        ),
      ]);
  }
}

/** Starting x/y scale of an object (what Entry's reset-size returns to). */
function originScale(name: string, ctx: Context): number {
  const properties = ctx.object?.properties;
  const read = (key: string) => {
    const value = properties?.get(key);
    return value?.type === "Number" ? value.value : null;
  };
  return (read(name) ?? read("size") ?? 100) / 100;
}

/** Expands compound assignment by reading, computing and writing back. */
function readModifyWrite(name: string, setType: string, node: AssignNode, ctx: Context): EntryBlock[] {
  const coordinate = READABLE_PROPERTIES[name];
  if (!coordinate) {
    return blocksOf([
      ctx.error(
        node,
        `'${name}' 은(는) ${node.operator} 연산을 지원하지 않습니다.`,
      ),
    ]);
  }
  const current = ctx.block("coordinate_object", [
    null,
    "self",
    null,
    coordinate,
  ]);
  const combined = combine(current, node.operator, node.value, ctx);
  return combined ? [ctx.block(setType, [combined, null])] : [];
}

/** tts voice/speed/pitch values to Entry codes (see SPEC-ADDENDUM.md 5). */
function ttsOption(
  table: Record<string, string>,
  node: Expr,
  label: string,
  ctx: Context,
): string | null {
  if (node.type !== "String")
    return ctx.error(node, `tts ${label}은(는) 문자열로 적어야 합니다.`);
  const key = node.value.trim().toLowerCase();
  const value = table[key];
  if (value === undefined) {
    const known = [...new Set(Object.values(table))].join(", ");
    return ctx.error(
      node,
      `tts ${label} '${node.value}' 을(를) 모릅니다. 쓸 수 있는 값: ${known}`,
    );
  }
  return value;
}

function compileColor(node: Expr, ctx: Context): EntryParam {
  if (node.type === "Color") return node.value;
  if (node.type === "Transparent") return "transparent";
  if (node.type === "String") return node.value;
  // Entry's colour slots take a value block as well as a picked colour, so any
  // expression that yields a colour string belongs here.
  return compileValue(node, ctx);
}

/**
 * set_color, set_fill_color, text_change_font_color and text_change_bg_color prefix '#' to any value
 * without one (entryjs block_brush.js, block_text.js), so 'transparent' becomes the invalid "#transparent"
 * and ends up black or unchanged: these blocks can never set transparent at run time (an Entry limit).
 * Static properties at the top of a declaration go straight into project.json and work.
 */
function rejectRuntimeTransparent(name: string, node: Node, ctx: Context): null {
  return ctx.error(
    node,
    `실행 중에는 ${name} 을(를) transparent 로 정할 수 없습니다. 엔트리의 색 블록은 '#' 로 시작하지 ` +
      `않는 값을 받으면 강제로 '#' 를 붙이는데, 그러면 transparent 가 잘못된 색이 되어 오히려 검은색으로 ` +
      `보입니다(엔트리 자체의 한계로, 이 프로젝트가 만들 수 있는 블록으로는 피할 방법이 없습니다). ` +
      `오브젝트/글상자 선언 맨 위에서 ${name} = transparent 로 정적으로만 쓸 수 있습니다.`,
  );
}

// ---------------------------------------------------------------------------
//  Function call statements
// ---------------------------------------------------------------------------
function compileCallStatement(node: ExpressionStatementNode, ctx: Context): EntryBlock[] {
  const call = node.expression;
  const fn = ctx.functionByName.get(call.callee);
  if (!fn && expansionBlock(call.callee)) {
    const block = compileExpansion(call, ctx, true);
    return block ? [block] : [];
  }
  if (!fn) {
    return blocksOf([
      ctx.error(
        node,
        `'${call.callee}' 함수를 찾을 수 없습니다. 내장 함수는 문장으로 쓸 수 없습니다.`,
      ),
    ]);
  }
  if (fn.isValue) {
    // Entry has no statement form of a value function: the call runs as the
    // condition of an empty `if`, which evaluates it once with no other effect.
    const value = compileValue(call, ctx);
    if (!value) return [];
    return [ctx.block('_if', [ctx.block('boolean_basic_operator', [value, 'EQUAL', ctx.text('')]), null], [[]])];
  }
  if (call.arguments.length !== fn.params.length) {
    return blocksOf([
      ctx.error(
        node,
        `함수 '${call.callee}' 는 인자가 ${fn.params.length}개여야 합니다.`,
      ),
    ]);
  }
  const params = compileCallArguments(fn, call.arguments, ctx);
  if (params.some((param) => param === null)) return [];
  // Functions without a return value get one trailing icon param (null).
  return [ctx.block(`func_${fn.id}`, [...params, null])];
}
