/** Converts Entry statement blocks to Tess: a block array becomes unindented lines. */
import { condOf, expansionCall, exprOf, targetName } from "./expr.ts";
import { UNPARKABLE_BLOCKS, expansionBlock } from "@tess/core";
import {
  append,
  tessString,
  tessNumber,
  tessComment,
  tessCommentLines,
  ownsResource,
  isExactNumber,
  tessLiteral,
  displayNamePart,
  tessToken,
} from "./ident.ts";
import type {
  DecompileContext,
  FunctionInfo,
  RawBlock,
  ResourceInfo,
} from "./types.ts";

const REVERSE_STOP_TARGET: Record<string, string> = {
  thisThread: "",
  // Legacy value no longer in Entry's dropdown: stops all code of this object, clones included.
  thisObject: "object",
  otherThread: "other",
  thisOnly: "me",
  other_objects: "them",
  all: "all",
};
const REVERSE_EFFECT: Record<string, string> = {
  color: "effect_color",
  brightness: "effect_brightness",
  transparency: "effect_alpha",
};
const REVERSE_TEXT_EFFECT: Record<string, string> = {
  fontBold: "text_bold",
  fontItalic: "text_italic",
  underLine: "text_underline",
  strike: "text_strikethrough",
};
// set_tts_property codes -> TTS_SPEAKERS/TTS_LEVELS aliases in packages/compiler/src/statement.ts
const REVERSE_TTS_SPEAKER: Record<string, string> = {
  kyuri: "female",
  jinho: "male",
  hana: "kind",
  dinna: "sweet",
  brown: "echo",
  minions: "mischievous",
  sally: "dainty",
  nsabina: "nsabina",
  nmammon: "nmammon",
  nmeow: "kitty",
  nwoof: "doggy",
};

export function indent(lines: string[]): string[] {
  return lines.map((line) => (line === "" ? line : `  ${line}`));
}

/**
 * Converts one thread (block array) to Tess lines.
 *
 * @param blocks blocks to convert
 * @param ctx decompile context
 * @returns source lines
 * @example
 * const lines = blocksToLines(blocks, ctx);
 */
export function blocksToLines(
  blocks: RawBlock[] | undefined,
  ctx: DecompileContext,
): string[] {
  const lines: string[] = [];
  for (const block of blocks ?? []) {
    append(lines, commentLines(block));
    append(lines, statementLines(block, ctx));
  }
  return lines;
}

/**
 * The note a block carries, as Tess comment lines above it. The compiler hangs
 * both forms — the one on the same line and the group above — on the first
 * block of the statement, so they all come back above it.
 */
export function commentLines(block: RawBlock | undefined): string[] {
  const value = String(block?.comment?.value ?? "").trimEnd();
  if (!value.trim()) return [];
  return tessCommentLines(value);
}

function branch(
  block: RawBlock,
  index: number,
  ctx: DecompileContext,
): string[] {
  return indent(blocksToLines(block.statements?.[index] ?? [], ctx));
}

/** Same as `branch`, for the body of a loop: `break`/`continue`/`skip` fit here. */
function loopBranch(
  block: RawBlock,
  index: number,
  ctx: DecompileContext,
): string[] {
  ctx.loopDepth += 1;
  try {
    return branch(block, index, ctx);
  } finally {
    ctx.loopDepth -= 1;
  }
}

function unsupported(
  ctx: DecompileContext,
  block: RawBlock | undefined,
): string[] {
  const type = block?.type ?? "(알 수 없음)";
  ctx.warnings.add(`문장 블록 '${type}' 은(는) 아직 옮길 수 없습니다.`);
  const paramsText = JSON.stringify(summarizeParams(block?.params)).slice(
    0,
    200,
  );
  return [
    tessComment(`[decompile] 지원하지 않는 블록: ${type} params=${paramsText}`),
  ];
}

function summarizeParams(params: any[] | undefined) {
  return (params ?? []).map((p) => {
    if (p === null || p === undefined) return null;
    if (typeof p !== "object") return p;
    return p.type;
  });
}

// eslint-disable-next-line complexity
/** ROW/COL — which way a table block works. */
function tableLine(property: unknown): string {
  return String(property) === "COL" ? "column" : "row";
}

/**
 * The `x y` pair of a `go` statement. A name directly followed by `(` reads as
 * a call, which would swallow the y coordinate, so such an x gets parentheses.
 */
function point(x: string, y: string): string {
  const looksLikeCall = /[\p{L}\p{N}_]$/u.test(x) && y.startsWith("(");
  return `${looksLikeCall ? `(${x})` : x} ${y}`;
}

/**
 * Flow blocks in value slots and what they do to the enclosing loop: Entry reads value slots
 * first, so they run there and restart (`continue_repeat`) or end (`stop_repeat` ->
 * `executor.breakLoop`) the loop; the outer block never runs.
 */
const LOOP_TRICK: Record<string, string> = {
  continue_repeat: "skip",
  stop_repeat: "skip", // inside the skip trick, so ignored; same behaviour as above.
};

/**
 * Recognises `wait_until_true(not(<흐름 블록>))` — the boolean slot that restarts
 * or ends a loop without spending a frame.
 */
function slotTrick(param: unknown): string | null {
  const not = param as RawBlock | undefined;
  if (not?.type !== "boolean_not") return null;
  const inner = not.params?.[1] as RawBlock | undefined;
  return LOOP_TRICK[inner?.type ?? ""] ?? null;
}

/**
 * Recognises the other carrier: a flow block dropped into the value slots of a
 * block that is never meant to run — usually a hardware one. Entry reads the
 * slots before the block itself, so the loop restarts or ends there and the
 * block is never reached.
 */
/**
 * A statement block parked in a value slot. `Entry.Scope.run` evaluates
 * `getParams()` before it looks at the block's own `func`, so such a statement
 * runs even when the block around it does nothing — the carrier idiom old works
 * use with hardware blocks. Returns the block inside the `function_field_*`
 * wrapper the slot stores it in.
 */
function parkedStatement(param: unknown): RawBlock | null {
  const field = param as RawBlock | undefined;
  if (
    field?.type !== "function_field_string" &&
    field?.type !== "function_field_boolean"
  )
    return null;
  const inner = field.params?.[0] as RawBlock | undefined;
  return inner && typeof inner === "object" ? inner : null;
}

/**
 * Whether reading a slot can be felt. Entry reads every slot before it runs the
 * block, so a slot beside the flow block is read for real — a plain value is
 * nothing, but a function call or a statement parked in a `function_field_*`
 * wrapper does something, and a block carrying one of those is left alone.
 */
function inertValue(param: unknown): boolean {
  if (param === null || param === undefined || typeof param !== "object")
    return true;
  const block = param as RawBlock;
  if ((block.statements?.length ?? 0) > 0) return false;
  if (block.type?.startsWith("func_") || block.type === "calc_rand") return false;
  if (
    block.type === "function_field_string" ||
    block.type === "function_field_boolean"
  )
    return false;
  return (block.params ?? []).every(inertValue);
}

function isParkedField(node: unknown): node is RawBlock {
  const type = (node as RawBlock | null)?.type;
  return type === "function_field_string" || type === "function_field_boolean";
}

/**
 * The statements a `function_field_*` chain holds, one Tess line each, or null
 * when one of them cannot stand in `do(...)`. Value blocks in the chain are read
 * for nothing and dropped.
 */
export function parkedItems(field: unknown, ctx: DecompileContext): string[] | null {
  const items: string[] = [];
  for (let node: unknown = field; isParkedField(node); node = node.params?.[1]) {
    const inner = node.params?.[0] as RawBlock | undefined;
    if (!inner || typeof inner !== "object" || !inner.type) continue;
    const line = parkedLine(inner, ctx);
    if (line === null) return null;
    if (line) items.push(line);
  }
  return items;
}

function parkedLine(inner: RawBlock, ctx: DecompileContext): string | null {
  if ((inner.statements?.length ?? 0) > 0 || UNPARKABLE_BLOCKS.has(inner.type!) || carriedTrick(inner)) {
    return null;
  }
  const warnings = new Set(ctx.warnings);
  const notices = new Set(ctx.notices);
  const rollback = () => {
    for (const entry of ctx.warnings) if (!warnings.has(entry)) ctx.warnings.delete(entry);
    for (const entry of ctx.notices) if (!notices.has(entry)) ctx.notices.delete(entry);
  };
  const lines = statementLines(inner, ctx);
  if (lines.length === 1 && !lines[0]!.startsWith("#")) return lines[0]!;
  rollback();
  if (lines.length === 0) return "";
  exprOf(inner, ctx);
  const value = ctx.warnings.size === warnings.size;
  rollback();
  return value ? "" : null;
}

/**
 * A block that does nothing here but carries statements in its value slots,
 * read as the `do(...)` of those statements. Null when any other slot does something.
 */
function carrierItems(block: RawBlock, ctx: DecompileContext): string[] | null {
  if ((block.statements?.length ?? 0) > 0) return null;
  const params = block.params ?? [];
  if (!params.some(isParkedField)) return null;
  const items: string[] = [];
  for (const param of params) {
    if (isParkedField(param)) {
      const inner = parkedItems(param, ctx);
      if (inner === null) return null;
      items.push(...inner);
    } else if (!inertValue(param)) {
      return null;
    }
  }
  return items;
}

export function carriedTrick(block: RawBlock | undefined): string | null {
  if (!block || (block.statements?.length ?? 0) > 0) return null;
  let carried: string | null = null;
  for (const param of block.params ?? []) {
    const trick =
      param !== null && param !== undefined && typeof param === "object"
        ? LOOP_TRICK[(param as RawBlock).type ?? ""]
        : undefined;
    if (trick) {
      carried = trick;
      continue;
    }
    if (!inertValue(param)) return null;
  }
  return carried;
}

/**
 * `in <list> add|insert <value>` is read as the table form when the value slot
 * opens with `row` or `column`, so a value starting with either word is
 * parenthesised to keep it an expression.
 */
function listValue(text: string): string {
  return /^(row|column)(?![\p{L}\p{N}_])/u.test(text) ? `(${text})` : text;
}

/** Text box statements, which do nothing on a sprite. */
const TEXT_BOX_STATEMENTS = new Set([
  "text_write",
  "text_append",
  "text_prepend",
  "text_flush",
  "text_change_font",
  "text_change_font_color",
  "text_change_bg_color",
  "text_change_effect",
]);

/**
 * `if f(...) == "":` with an empty body is how a value function called as a
 * statement compiles; read it back as the plain call.
 */
function discardedCall(block: any, ctx: DecompileContext): any | null {
  if (block.statements?.[0]?.length) return null;
  const test = block.params?.[0];
  if (test?.type !== "boolean_basic_operator" || test.params?.[1] !== "EQUAL") return null;
  const [call, , empty] = test.params;
  if (empty?.type !== "text" || String(empty.params?.[0] ?? "") !== "") return null;
  if (typeof call?.type !== "string" || !call.type.startsWith("func_")) return null;
  return ctx.functionsById.has(call.type.slice("func_".length)) ? call : null;
}

function statementLines(block: any, ctx: DecompileContext): string[] {
  if (!block || typeof block !== "object" || !block.type) return [];
  const p = block.params ?? [];
  const at = (i: number) => p[i];
  const e = (i: number) => exprOf(at(i), ctx);

  // Asked before the block's own name, because the carrier is often a block the
  // decompiler knows — a sound to play, a move to make over a second. Written
  // as the flow block inside a loop; outside one it never reaches the block
  // either, so nothing is written. Both are quiet.
  {
    const carried = carriedTrick(block);
    if (carried) return ctx.loopDepth > 0 ? [carried] : [];
  }

  // entry runs a text box block on a sprite as nothing; Tess refuses it there.
  if (ctx.spriteScripts && TEXT_BOX_STATEMENTS.has(block.type)) {
    ctx.notices.add(`글상자 블록 '${block.type}' 이(가) 그림 오브젝트에 있어 주석으로 남겼습니다 (엔트리에서도 아무 일도 하지 않습니다).`);
    return [tessComment(`[decompile] 그림 오브젝트의 글상자 블록 (실행되지 않음): ${block.type}`)];
  }

  switch (block.type) {
    // --- Event hats are handled where threads are built (events.js); skipped defensively here.
    case "when_run_button_click":
    case "when_scene_start":
    case "when_some_key_pressed":
    case "when_object_click":
    case "when_message_cast":
    case "when_clone_start":
      return [];

    // --- control flow ---------------------------------------------------------
    case "_if": {
      const discarded = discardedCall(block, ctx);
      if (discarded) return [exprOf(discarded, ctx)];
      if (!block.statements?.[0]?.length && isParkedField(at(0))) {
        const items = parkedItems(at(0), ctx);
        if (items) return [`do(${items.join(", ")})`];
      }
      return [`if ${condOf(at(0), ctx)}:`, ...branch(block, 0, ctx), "end"];
    }
    case "if_else":
      return [
        `if ${condOf(at(0), ctx)}:`,
        ...branch(block, 0, ctx),
        "else:",
        ...branch(block, 1, ctx),
        "end",
      ];
    case "repeat_basic":
      return [`repeat ${e(0)}:`, ...loopBranch(block, 0, ctx), "end"];
    case "repeat_inf":
      return ["forever:", ...loopBranch(block, 0, ctx), "end"];
    /**
     * Maze lesson loop: its `func` never sets `script.isLooped`, so an iteration spends no frame;
     * mapped with a trailing `skip`. An empty body does nothing in Entry either (`getBlocks().length === 0`).
     */
    case "ai_repeat_until_reach": {
      if (!block.statements?.[0]?.length) return [];
      return [
        "forever:",
        ...loopBranch(block, 0, ctx),
        ...indent(["skip"]),
        "end",
      ];
    }
    case "repeat_while_true": {
      const kind = at(1) === "until" ? "until" : "while";
      return [`${kind} ${condOf(at(0), ctx)}:`, ...loopBranch(block, 0, ctx), "end"];
    }
    case "wait_second": {
      // The slot's statements run, then the wait reads `undefined` as 0 seconds.
      const items = isParkedField(at(0)) ? parkedItems(at(0), ctx) : null;
      if (items) return [...(items.length ? [`do(${items.join(", ")})`] : []), "wait 0"];
      return [`wait ${e(0)}`];
    }
    case "wait_until_true": {
      // Entry raises the message on the spot and reads the scope as true.
      if (at(0)?.type === "message_cast_wait") {
        return [`send ${tessString(ctx.messageName(at(0).params?.[0]))} now`];
      }
      const trick = slotTrick(at(0));
      if (!trick) return [`wait ${condOf(at(0), ctx)}`];
      // Outside a loop there is no scope to rewind, so the wait returns its own scope and Entry
      // checks the same block every frame: it waits forever.
      if (ctx.loopDepth === 0) return ["wait false"];
      return [trick];
    }
    case "stop_repeat":
      return ["break"];
    case "continue_repeat":
      return ["continue"];
    case "restart_project":
      return ["restart"];
    case "stop_run":
      return ["stop project"];
    case "stop_object": {
      const target = REVERSE_STOP_TARGET[at(0)];
      return [
        target === undefined
          ? unsupported(ctx, block)[0]
          : `stop${target ? ` ${target}` : ""}`,
      ];
    }

    // --- signals, clones, scenes ----------------------------------------------
    case "message_cast":
    case "message_cast_wait": {
      const name = ctx.messageName(at(0));
      return [
        `${block.type === "message_cast_wait" ? "call" : "send"} ${tessString(name)}`,
      ];
    }
    case "create_clone": {
      const target = at(0);
      return [
        target === "self"
          ? "clone"
          : `clone ${tessString(targetName(ctx, target))}`,
      ];
    }
    case "delete_clone":
      return ["del clone"];
    case "remove_all_clones":
      return ["del clones"];
    case "start_scene": {
      const scene = ctx.scenesById.get(at(0));
      // A scene deleted while blocks still pointed at it leaves a jump that can
      // never run. Keeping it would only fail the build, so note it instead.
      if (!scene) {
        ctx.warnings.add(
          `장면 id '${at(0)}' 이(가) 작품에 없어 그 자리로 가는 'jump' 를 주석으로 남겼습니다.`,
        );
        return [
          tessComment(
            `[decompile] jump ${tessString(String(at(0)))} — 작품에 없는 장면입니다`,
          ),
        ];
      }
      return [`jump ${tessString(scene.identifier)}`];
    }
    case "start_neighbor_scene":
      return [`jump ${at(0) === "next" ? "next" : "back"}`];

    // --- movement -------------------------------------------------------------
    case "move_direction":
      return [`forward ${e(0)}`];
    case "move_to_angle":
      return [`forward ${e(1)} at ${e(0)}`];
    case "bounce_wall":
      return ["bounce"];
    case "move_xy_time":
      return [`move ${e(1)} ${e(2)} in ${e(0)}`];
    case "move_x":
      return [`x += ${e(0)}`];
    case "move_y":
      return [`y += ${e(0)}`];
    case "locate": {
      const target = at(0);
      return [
        target === "self"
          ? "# go self (엔트리 원본이 자기 자신으로 이동)"
          : `go ${tessString(targetName(ctx, target))}`,
      ];
    }
    case "locate_object_time": {
      const target = at(1);
      return [`go ${tessString(targetName(ctx, target))} in ${e(0)}`];
    }
    case "locate_x":
      return [`x = ${e(0)}`];
    case "locate_y":
      return [`y = ${e(0)}`];
    case "locate_xy":
      return [`go ${point(e(0), e(1))}`];
    case "locate_xy_time":
      return [`go ${point(e(1), e(2))} in ${e(0)}`];
    case "rotate_relative":
      return [`turn ${e(0)}`];
    case "rotate_by_time":
      return [`turn ${e(1)} in ${e(0)}`];
    case "rotate_absolute":
      return [`angle = ${e(0)}`];
    case "direction_relative":
      return [`steer ${e(0)}`];
    case "direction_relative_duration":
      return [`steer ${e(1)} in ${e(0)}`];
    case "direction_absolute":
      return [`way = ${e(0)}`];
    case "see_angle_object":
      return [`look ${tessString(targetName(ctx, at(0)))}`];

    // --- looks and speech -----------------------------------------------------
    case "show":
      return ["show"];
    case "hide":
      return ["hide"];
    case "show_variable":
      return [`show ${ctx.varName(at(0))}`];
    case "hide_variable":
      return [`hide ${ctx.varName(at(0))}`];
    case "show_list":
      return [`show ${ctx.varName(at(0))}`];
    case "hide_list":
      return [`hide ${ctx.varName(at(0))}`];
    case "set_visible_project_timer":
      return [`${at(1) === "SHOW" ? "show" : "hide"} timer`];
    case "set_visible_answer":
      return [`${at(0) === "SHOW" ? "show" : "hide"} answer`];
    case "change_to_next_shape":
      return [at(0) === "prev" ? "prev costume" : "next costume"];
    case "change_to_some_shape":
      return [`costume = ${resourceExpr(at(0), ctx, ctx.picturesById)}`];
    case "dialog":
      return [`${at(1) === "think" ? "think" : "say"} ${e(0)}`];
    case "dialog_time":
      return [`${at(2) === "think" ? "think" : "say"} ${e(0)} for ${e(1)}`];
    case "flip_y":
      return ["flip x"]; // Entry's flip_x/flip_y names are swapped
    case "flip_x":
      return ["flip y"];
    case "change_object_index":
      return [
        (
          {
            FRONT: "order first",
            FORWARD: "order front",
            BACKWARD: "order back",
            BACK: "order last",
          } as Record<string, string>
        )[at(0)]!,
      ];
    case "reset_scale_size":
      return ["reset size"];
    case "set_scale_size":
      return [`size = ${e(0)}`];
    case "change_scale_size":
      return [`size += ${e(0)}`];
    case "stretch_scale_size":
      return [`${at(0) === "WIDTH" ? "scale_x" : "scale_y"} += ${e(1)}`];
    case "change_effect_amount":
      return [`${REVERSE_EFFECT[at(0)] ?? tessToken(at(0))} = ${e(1)}`];
    case "add_effect_amount":
      return [`${REVERSE_EFFECT[at(0)] ?? tessToken(at(0))} += ${e(1)}`];
    case "erase_all_effects":
      return ["clear effects"];

    // --- legacy names ---------------------------------------------------------
    // Sets size to N% of the saved scale; Tess `scale_x` is % of the costume's original, so the
    // saved scale (the declared %) is multiplied in.
    case "set_scale_percent": {
      const saved = ctx.objectScale;
      if (!saved) return unsupported(ctx, block);
      const value = e(0);
      return [
        `scale_x = ${value} * ${tessNumber(saved.x)} / 100`,
        `scale_y = ${value} * ${tessNumber(saved.y)} / 100`,
      ];
    }
    // Multiplies the current size by (N+100)%; Entry's size is proportional to both axes, so one product matches.
    case "change_scale_percent":
      return [`size = size * (${e(0)} + 100) / 100`];
    // Legacy effect blocks; only `set_effect` `opacity` runs the other way (opacity vs transparency).
    case "set_effect":
    case "set_entity_effect": {
      const name = at(0) === "opacity" ? "transparency" : at(0);
      const value = at(0) === "opacity" ? `100 - ${e(1)}` : e(1);
      return [`${REVERSE_EFFECT[name] ?? tessToken(name)} = ${value}`];
    }
    case "set_effect_amount":
      return [`${REVERSE_EFFECT[at(0)] ?? tessToken(at(0))} += ${e(1)}`];
    case "reset_project_timer":
      return ["reset timer"];
    case "remove_dialog":
      return ["clear bubble"];

    // --- text boxes -----------------------------------------------------------
    case "text_write":
      return [`write ${e(0)}`];
    case "text_append":
      return [`append ${e(0)}`];
    case "text_prepend":
      return [`prepend ${e(0)}`];
    case "text_flush":
      return ["clear text"];
    case "text_change_font":
      return [`font = ${tessString(at(0))}`];
    case "text_change_font_color":
      return [`font_color = ${colorExpr(at(0), ctx)}`];
    case "text_change_bg_color":
      return [`bg_color = ${colorExpr(at(0), ctx)}`];
    case "text_change_effect": {
      const name = REVERSE_TEXT_EFFECT[at(0)];
      return name
        ? [`${name} = ${at(1) === "on" ? "true" : "false"}`]
        : unsupported(ctx, block);
    }

    // --- brush ----------------------------------------------------------------
    case "start_drawing":
      return ["start draw"];
    case "stop_drawing":
      return ["stop draw"];
    case "start_fill":
      return ["start fill"];
    case "stop_fill":
      return ["stop fill"];
    case "brush_stamp":
      return ["stamp"];
    case "brush_erase_all":
      return ["clear draw"];
    case "set_color":
      return [`draw_color = ${colorExpr(at(0), ctx)}`];
    case "set_fill_color":
      return [`fill_color = ${colorExpr(at(0), ctx)}`];
    case "set_random_color":
      return ["draw_color = random_color()"];
    case "set_thickness":
      return [`draw_width = ${e(0)}`];
    case "change_thickness":
      return [`draw_width += ${e(0)}`];
    case "set_brush_tranparency":
      return [`draw_alpha = ${e(0)}`];
    case "change_brush_transparency":
      return [`draw_alpha += ${e(0)}`];

    // --- timer ----------------------------------------------------------------
    case "choose_project_timer_action": {
      const action = (
        {
          START: "start timer",
          STOP: "stop timer",
          RESET: "reset timer",
        } as Record<string, string>
      )[at(1)];
      return action ? [action] : unsupported(ctx, block);
    }

    // --- sound ----------------------------------------------------------------
    case "sound_something_with_block":
      return [`play sound ${resourceExpr(at(0), ctx, ctx.soundsById)}`];
    case "sound_something_wait_with_block":
      return [
        `play sound ${resourceExpr(at(0), ctx, ctx.soundsById)} and wait`,
      ];
    case "sound_something_second_with_block":
      return [
        `play sound ${resourceExpr(at(0), ctx, ctx.soundsById)} for ${e(1)}`,
      ];
    case "sound_something_second_wait_with_block":
      return [
        `play sound ${resourceExpr(at(0), ctx, ctx.soundsById)} for ${e(1)} and wait`,
      ];
    case "sound_from_to":
      return [
        `play sound ${resourceExpr(at(0), ctx, ctx.soundsById)} from ${e(1)} to ${e(2)}`,
      ];
    case "sound_from_to_and_wait":
      return [
        `play sound ${resourceExpr(at(0), ctx, ctx.soundsById)} from ${e(1)} to ${e(2)} and wait`,
      ];
    case "play_bgm":
      return [`play bgm ${resourceExpr(at(0), ctx, ctx.soundsById)}`];
    case "stop_bgm":
      return ["stop bgm"];
    case "sound_silent_all":
      return [`stop sound ${at(0) === "thisOnly" ? "this" : "all"}`];
    case "sound_volume_set":
      return [`sound_volume = ${e(0)}`];
    case "sound_volume_change":
      return [`sound_volume += ${e(0)}`];
    case "sound_speed_set":
      return [`sound_speed = ${e(0)}`];
    case "sound_speed_change":
      return [`sound_speed += ${e(0)}`];

    // --- TTS read aloud (addendum) --------------------------------------------
    case "read_text":
      return [`read ${e(0)}`];
    case "read_text_wait_with_block":
      return [`read ${e(0)} and wait`];
    case "set_tts_property": {
      // Speed and pitch keep their codes (the same code means opposite things, so aliases would mislead; see 9).
      return [
        `tts voice ${tessString(REVERSE_TTS_SPEAKER[at(0)] ?? at(0))} ` +
          `speed ${tessString(String(at(1)))} pitch ${tessString(String(at(2)))}`,
      ];
    }

    // --- tables ---------------------------------------------------------------
    case "append_row_to_table":
      return [`in ${ctx.tableName(at(0))} add ${tableLine(at(1))}`];
    case "insert_row_to_table":
      return [
        `in ${ctx.tableName(at(0))} insert ${tableLine(at(2))} at ${exprOf(at(1), ctx)}`,
      ];
    case "delete_row_from_table":
      return [
        `remove ${ctx.tableName(at(0))} ${tableLine(at(2))} ${exprOf(at(1), ctx)}`,
      ];
    case "set_value_from_table":
      return [
        `${ctx.tableName(at(0))}[${exprOf(at(1), ctx)}, ${exprOf(at(2), ctx)}] = ${e(3)}`,
      ];
    case "set_value_from_cell":
      return [`${ctx.tableName(at(0))}[${exprOf(at(1), ctx)}] = ${e(2)}`];
    case "save_current_table":
      return [`save ${ctx.tableName(at(0))}`];
    case "open_table":
      return [`show ${ctx.tableName(at(0))}`];
    case "open_table_wait":
      return [`show ${ctx.tableName(at(0))} for ${e(1)}`];
    case "open_table_chart":
      // Entry counts charts from 0; Tess counts from 1 like other numbers.
      return [
        `show ${ctx.tableName(at(0))} chart ${tessNumber(Number(at(1) ?? 0) + 1)}`,
      ];
    case "close_table_chart":
      return ["hide chart"];

    // --- data -----------------------------------------------------------------
    case "ask_and_wait":
      return [`ask ${e(0)}`];
    case "add_value_to_list":
      return [`in ${ctx.varName(at(1))} add ${listValue(e(0))}`];
    case "insert_value_to_list":
      return [
        `in ${ctx.varName(at(1))} insert ${listValue(e(0))} at ${exprOf(at(2), ctx)}`,
      ];
    case "remove_value_from_list":
      return [`remove ${ctx.varName(at(1))}[${exprOf(at(0), ctx)}]`];
    case "change_value_list_index":
      return [`${ctx.varName(at(0))}[${exprOf(at(1), ctx)}] = ${e(2)}`];

    // --- variables ------------------------------------------------------------
    case "set_variable":
      return [`${ctx.varName(at(0))} = ${e(1)}`];
    case "change_variable":
      return [`${ctx.varName(at(0))} += ${e(1)}`];
    case "set_func_variable": {
      const name = ctx.funcLocalName(at(0));
      if (name === null) {
        // Entry finds nothing to write to and throws inside the block, so the
        // value never lands. Leaving the line out is that, without the throw.
        ctx.notices.add(
          `'${at(0)}' 은(는) 다른 함수의 지역변수라 엔트리에서도 값이 들어가지 않습니다. 그 문장은 옮기지 않았습니다.`,
        );
        return [];
      }
      return [`${name} = ${e(1)}`];
    }

    default: {
      if (block.type.startsWith("func_"))
        return functionCallStatement(block, ctx);
      if (expansionBlock(block.type)?.kind === "statement")
        return [expansionCall(block, ctx)];
      const carried = carrierItems(block, ctx);
      if (carried) {
        ctx.notices.add(
          `'${block.type}' 은(는) 값 칸의 문장만 do(...) 로 옮겼습니다 (블록 자체는 실행기에서 아무 일도 하지 않습니다).`,
        );
        return [`do(${carried.join(", ")})`];
      }
      // Statements parked in the value slots run first, then the block itself.
      const parked = (block.params ?? [])
        .map(parkedStatement)
        .filter((inner: RawBlock | null): inner is RawBlock => inner !== null)
        .flatMap((inner: RawBlock) => statementLines(inner, ctx));
      return [...parked, ...unsupported(ctx, block)];
    }
  }
}

/**
 * Colour params come as a plain '#RRGGBB' string or wrapped in a value block
 * (`{type:'number', params:['#RRGGBB']}`, common from the editor's colour field). Unwrapped,
 * the block would stringify to "[object Object]"; computed values go through exprOf.
 */
export function colorExpr(value: any, ctx?: DecompileContext): string {
  const literal = literalStringOf(value);
  if (literal !== null) {
    // `#RRGGBB` and `#RRGGBBAA` (also read by the canvas) are colour literals.
    if (/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(literal)) return literal;
    if (literal === "transparent") return "transparent";
    return tessString(literal);
  }
  return ctx ? exprOf(value, ctx) : tessString(String(value ?? ""));
}

/** String value of a literal value block (or primitive), or null for computed values. */
function literalStringOf(value: any): string | null {
  const raw = literalOf(value);
  return typeof raw === "string" ? raw : null;
}

/**
 * The raw literal behind a value slot, or null when the slot is computed.
 * Entry stores the same literal as a string or as a number depending on how it
 * was entered — even inside a `text` block — so both come back.
 */
function literalOf(value: any): string | number | null {
  if (typeof value === "string" || typeof value === "number") return value;
  if (
    value &&
    typeof value === "object" &&
    (value.type === "number" || value.type === "text")
  ) {
    const raw = value.params?.[0];
    if (typeof raw === "string" || typeof raw === "number") return raw;
  }
  return null;
}

/**
 * Costume/sound value slots may hold a real Entry id as a string (Entry matches id, then name, then
 * index). Ids change on recompile, so an id found in the project is written as that resource's name,
 * like get_pictures/get_sounds.
 */
function resourceExpr(
  value: any,
  ctx: DecompileContext,
  byId: Map<string, ResourceInfo>,
): string {
  const raw = literalOf(value);
  const literal = raw === null ? null : String(raw);
  if (literal !== null && byId.has(literal)) {
    const info = byId.get(literal)!;
    // Inside functions ids stay as is; their declarations carry `force id`, so recompiles keep them
    // (see index.ts). Inside a function owned by this object, the name is unambiguous and is used.
    if (ctx.inFunction && !ownsResource(ctx, info)) return tessString(literal);
    return tessString(info.identifier);
  }
  // Nth-resource index. Entry reads the slot as a string, so the index turns up
  // as a `text` block or a bare value just as often as a `number` block;
  // emitting the string form back compiles to a missing-resource error.
  if (literal !== null && isExactNumber(literal))
    return tessNumber(Number(literal));
  return exprOf(value, ctx);
}

/**
 * Turns a project.functions[i].content top block (function_create[_value]) into
 * `function name(a, b): ... end`; called by index.ts over the function list, names come from ctx.functionsById.
 */
export function functionDeclarationLines(
  fn: FunctionInfo,
  createBlock: RawBlock,
  ctx: DecompileContext,
  ownerId: string | null = null,
): string[] {
  const p = createBlock.params ?? [];
  const isValue = createBlock.type === "function_create_value";
  // Functions are global in Entry, so literal resource ids are not mapped to names (see forcedIds in
  // index.ts buildContext); with `ownerId` the declaration lands in that object's fragment and uses names.
  const previousInFunction = ctx.inFunction;
  const previousOwner = ctx.functionOwnerId;
  const previousFunctionId = ctx.functionId;
  ctx.inFunction = true;
  ctx.functionOwnerId = ownerId;
  // Only this function's own parameters are in scope in its body, the way entry
  // scopes them at run time.
  ctx.functionId = fn.id;
  const body = indent(blocksToLines(createBlock.statements?.[0] ?? [], ctx));
  const returnExpr = isValue ? exprOf(p[3], ctx) : null;
  ctx.inFunction = previousInFunction;
  ctx.functionOwnerId = previousOwner;
  ctx.functionId = previousFunctionId;

  // Entry keeps function locals in a table on the function and initialises them
  // at each call; `var` at the top of the body is the same thing in Tess.
  const locals = (fn.locals ?? []).map(
    (local) =>
      `var ${local.name}${displayNamePart(local.name, local.entryName)} = ${tessLiteral(local.value)}`,
  );

  const lines = [
    ...commentLines(createBlock),
    `function ${fn.name}(${fn.params.join(", ")}):`,
    ...indent(locals),
    ...indent(fn.saveKind ? [fn.saveKind === "async" ? "save async" : "save"] : []),
    ...body,
  ];
  if (isValue) lines.push(...indent([`return ${returnExpr}`]));
  lines.push("end");
  return lines;
}

function functionCallStatement(
  block: RawBlock,
  ctx: DecompileContext,
): string[] {
  const fn = ctx.functionsById.get(block.type!.slice("func_".length));
  if (!fn) return unsupported(ctx, block);
  // Saving is calling the save manager's empty function.
  if (fn.saveKind && !fn.saveBody) return [fn.saveKind === "async" ? "save async" : "save"];
  const p = block.params ?? [];
  const args = p
    .filter((_: unknown, i: number) => i < fn.params.length)
    .map((param: unknown) => exprOf(param, ctx));
  return [`${fn.name}(${args.join(", ")})`];
}
