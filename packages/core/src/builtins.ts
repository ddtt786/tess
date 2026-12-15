import { EXPANSION_BLOCKS, expansionBlock } from "./expansion.ts";

/**
 * @fileoverview Builtin identifiers defined by the spec.
 */

/**
 * Read-only state values.
 *
 * @type {Set<string>}
 *
 * @example
 * STATE_VALUES.has("mouse_down"); // true
 * STATE_VALUES.has("costume"); // false
 */
export const STATE_VALUES = new Set([
  "mouse_down",
  "clicked",
  "boost_mode",
  "touchable",
  "device",
  "user_id",
  "nickname",
  "timer",
  "answer",
  "block_count",
  "costume_number",
  "can_save",
]);

/**
 * Builtin function names.
 *
 * @type {Set<string>}
 *
 * @example
 * BUILTIN_FUNCTIONS.has("sin"); // true
 * BUILTIN_FUNCTIONS.has("random_color"); // true
 */
export const BUILTIN_FUNCTIONS = new Set([
  "key_down",
  "touching",
  "type",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "log2",
  "ln",
  "log10",
  "floor",
  "ceil",
  "round",
  "abs",
  "factorial",
  "num",
  "str",
  "bool",
  "random",
  "root",
  "x",
  "y",
  "angle",
  "way",
  "size",
  "costume",
  "costume_number",
  "distance",
  "block_count",
  "text_content",
  "length",
  "slice",
  "count",
  "join",
  "index_of",
  "replace",
  "reverse",
  "uppercase",
  "lowercase",
  "contains",
  "sound_duration",
  "now",
  "to_hex",
  "from_hex",
  "random_color",
  "row_count",
  "column_count",
  "last_row",
  "correlation",
  "lookup",
  "sum",
  "average",
  "maximum",
  "minimum",
  "stdev",
  "median",
  ...Object.keys(EXPANSION_BLOCKS),
]);

/**
 * Option identifiers.
 *
 * @type {Set<string>}
 *
 * @example
 * OPTION_KEYWORDS.has("red"); // true
 */
export const OPTION_KEYWORDS = new Set(["red", "green", "blue"]);

/**
 * Text-box-only properties.
 *
 * @type {Set<string>}
 *
 * @example
 * TEXT_ONLY_PROPERTIES.has("font_size"); // true
 */
export const TEXT_ONLY_PROPERTIES = new Set([
  "text_content",
  "font",
  "font_color",
  "bg_color",
  "font_size",
  "text_bold",
  "text_italic",
  "text_underline",
  "text_strikethrough",
  "text_align",
  "line_break",
]);

/**
 * Writable object properties.
 *
 * @type {Set<string>}
 *
 * @example
 * OBJECT_PROPERTIES.has("x"); // true
 * OBJECT_PROPERTIES.has("effect_color"); // true
 */
export const OBJECT_PROPERTIES = new Set([
  "x",
  "y",
  "size",
  "scale_x",
  "scale_y",
  "angle",
  "way",
  "costume",
  "rotation",
  "effect_color",
  "effect_brightness",
  "effect_alpha",
  "draw_color",
  "draw_width",
  "draw_alpha",
  "fill_color",
  "sound_volume",
  "sound_speed",
]);

/** Names with meaning without a declaration; declaring one as a variable, parameter or function shadows it. */
export const BUILTIN_NAMES = new Set([
  ...STATE_VALUES,
  ...BUILTIN_FUNCTIONS,
  ...OPTION_KEYWORDS,
  ...TEXT_ONLY_PROPERTIES,
  ...OBJECT_PROPERTIES,
]);

/** Entry judgement blocks; a slot holding one reads JS `true`/`false`. */
export const BOOLEAN_BLOCK_TYPES = new Set([
  "True", "False",
  "boolean_basic_operator", "boolean_and_or", "boolean_not",
  "is_clicked", "is_object_clicked", "is_press_some_key", "reach_something",
  "is_type", "is_boost_mode", "is_current_device_type", "is_touch_supported",
  "is_included_in_list", "function_field_boolean",
  "boolean_and", "boolean_or", "boolean_equal", "boolean_bigger", "boolean_smaller",
  "boolean_comparison", "true_or_false", "function_param_boolean", "check_goal_success",
  "check_microphone", "check_connected_camera", "check_compare_age", "check_detected_emotion",
  "check_detected_face", "check_detected_gender", "check_detected_hand", "check_detected_object",
  "check_detected_pose", "is_detected_among_objects", "is_group", "is_which_gesture",
  "is_which_hand", "model_is_trained", "video_check_webcam", "video_is_model_loaded",
  "video_object_detected", "check_weather", "check_finedust", "check_city_weather",
  "check_city_finedust", "check_cur_weather", "check_cur_finddust", "check_day_weather",
  "check_time_weather", "check_disaster_alert",
]);

/** Whether an Entry block of this type is a judgement. */
export function isBooleanBlockType(type: string): boolean {
  return BOOLEAN_BLOCK_TYPES.has(type)
    || type.startsWith("booleanParam_")
    || expansionBlock(type)?.kind === "boolean";
}

/**
 * Blocks a `function_field_*` slot cannot run: they span frames or end the
 * script or loop, and Entry only starts them while reading the slot.
 */
export const UNPARKABLE_BLOCKS = new Set([
  "wait_second", "wait_until_true", "dialog_time", "move_xy_time", "locate_xy_time",
  "locate_object_time", "rotate_by_time", "direction_relative_duration", "message_cast_wait",
  "ask_and_wait", "sound_something_wait_with_block", "sound_something_second_wait_with_block",
  "sound_from_to_and_wait", "read_text_wait_with_block", "stop_repeat", "continue_repeat",
  "stop_object", "restart_project", "stop_run",
]);
