/**
 * @fileoverview Entry expansion blocks (weather, festival, disaster alerts, guidelines, ...) and AI
 * blocks, as value/judgement/statement calls of fields and value slots. Names keep Entry's block types.
 */

/** Metadata of one expansion block: its Entry module and slots. */
export interface ExpansionBlock {
  /** Module Entry loads for the block (e.g. 'weather', 'festival'). */
  module: string;
  /** Block shape: 'value', 'boolean', or 'statement' (written as a call statement). */
  kind: string;
  /** Slot kinds in order: 'field' takes text (dropdown), 'value' takes an expression. */
  slots: string[];
  /**
   * Blocks Entry files under AI rather than expansion; they need their module in
   * `project.aiUtilizeBlocks`.
   */
  ai?: boolean;
  /** Entry keeps one more empty param after the slots (the block's icon). */
  indicator?: boolean;
}

/** Every expansion block definition. */
export const EXPANSION_BLOCKS = {
  count_disaster_behavior: {
    module: 'behaviorConductDisaster', kind: 'value',
    slots: ['field', 'field'], // CATEGORY SUB_CATEGORY
  },
  get_disaster_behavior: {
    module: 'behaviorConductDisaster', kind: 'value',
    slots: ['field', 'field', 'value'], // CATEGORY SUB_CATEGORY NUMBER
  },
  count_lifeSafety_behavior: {
    module: 'behaviorConductLifeSafety', kind: 'value',
    slots: ['field', 'field'], // CATEGORY SUB_CATEGORY
  },
  get_lifeSafety_behavior: {
    module: 'behaviorConductLifeSafety', kind: 'value',
    slots: ['field', 'field', 'value'], // CATEGORY SUB_CATEGORY NUMBER
  },
  count_disaster_alert: {
    module: 'disasterAlert', kind: 'value',
    slots: ['field'], // CATEGORY
  },
  get_disaster_alert: {
    module: 'disasterAlert', kind: 'value',
    slots: ['field', 'value', 'field'], // CATEGORY NUMBER OPTION
  },
  check_disaster_alert: {
    module: 'disasterAlert', kind: 'boolean',
    slots: ['field'], // CATEGORY
  },
  count_disaster_guideline: {
    module: 'emergencyActionGuidelines', kind: 'value',
    slots: ['field', 'field'], // CATEGORY SUB_CATEGORY
  },
  get_disaster_guideline: {
    module: 'emergencyActionGuidelines', kind: 'value',
    slots: ['field', 'field', 'value'], // CATEGORY SUB_CATEGORY NUMBER
  },
  count_social_disaster_guideline: {
    module: 'emergencyActionGuidelines', kind: 'value',
    slots: ['field', 'field'], // CATEGORY SUB_CATEGORY
  },
  get_social_disaster_guideline: {
    module: 'emergencyActionGuidelines', kind: 'value',
    slots: ['field', 'field', 'value'], // CATEGORY SUB_CATEGORY NUMBER
  },
  count_safety_accident_guideline: {
    module: 'emergencyActionGuidelines', kind: 'value',
    slots: ['field', 'field'], // CATEGORY SUB_CATEGORY
  },
  get_safety_accident_guideline: {
    module: 'emergencyActionGuidelines', kind: 'value',
    slots: ['field', 'field', 'value'], // CATEGORY SUB_CATEGORY NUMBER
  },
  count_festival: {
    module: 'festival', kind: 'value',
    slots: ['field', 'field'], // LOCATION MONTH
  },
  get_festival_info: {
    module: 'festival', kind: 'value',
    slots: ['field', 'field', 'value', 'field'], // LOCATION MONTH NUMBER TYPE
  },
  check_city_weather: {
    module: 'weather', kind: 'boolean',
    slots: ['field', 'field', 'field', 'field'], // DATE LOCATION SUBLOCATION WEATHER
  },
  check_city_finedust: {
    module: 'weather', kind: 'boolean',
    slots: ['field', 'field', 'field'], // LOCATION SUBLOCATION FINEDUST
  },
  get_city_weather_data: {
    module: 'weather', kind: 'value',
    slots: ['field', 'field', 'field', 'field'], // DATE LOCATION SUBLOCATION TYPE
  },
  get_current_city_weather_data: {
    module: 'weather', kind: 'value',
    slots: ['field', 'field', 'field'], // LOCATION SUBLOCATION TYPE
  },
  get_today_city_temperature: {
    module: 'weather', kind: 'value',
    slots: ['field', 'field', 'field'], // LOCATION SUBLOCATION TIME
  },
  check_weather: {
    module: 'weather', kind: 'boolean',
    slots: ['field', 'field', 'field'], // DATE LOCATION WEATHER
  },
  check_finedust: {
    module: 'weather', kind: 'boolean',
    slots: ['field', 'field'], // LOCATION FINEDUST
  },
  get_weather_data: {
    module: 'weather', kind: 'value',
    slots: ['field', 'field', 'field'], // DATE LOCATION TYPE
  },
  get_current_weather_data: {
    module: 'weather', kind: 'value',
    slots: ['field', 'field'], // LOCATION TYPE
  },
  get_today_temperature: {
    module: 'weather', kind: 'value',
    slots: ['field', 'field'], // LOCATION TIME
  },
  get_cur_weather: {
    module: 'weather', kind: 'value',
    slots: ['value'], // LOCATION
  },
  get_cur_wind: {
    module: 'weather', kind: 'value',
    slots: ['value'], // LOCATION
  },
  get_cur_weather_data: {
    module: 'weather', kind: 'value',
    slots: ['value', 'field'], // LOCATION TYPE
  },
  check_cur_weather: {
    module: 'weather', kind: 'boolean',
    slots: ['value', 'field'], // LOCATION WEATHER
  },
  check_cur_finddust: {
    module: 'weather', kind: 'boolean',
    slots: ['value', 'field'], // LOCATION FINEDUST
  },
  get_day_weather: {
    module: 'weather', kind: 'value',
    slots: ['field', 'value'], // DATE LOCATION
  },
  get_day_weather_data: {
    module: 'weather', kind: 'value',
    slots: ['field', 'value', 'field'], // DATE LOCATION TYPE
  },
  check_day_weather: {
    module: 'weather', kind: 'boolean',
    slots: ['field', 'value', 'field'], // DATE LOCATION WEATHER
  },
  get_time_weather: {
    module: 'weather', kind: 'value',
    slots: ['value', 'field'], // LOCATION TIME
  },
  get_time_weather_data: {
    module: 'weather', kind: 'value',
    slots: ['value', 'field', 'field'], // LOCATION TIME TYPE
  },
  check_time_weather: {
    module: 'weather', kind: 'boolean',
    slots: ['value', 'field', 'field'], // LOCATION TIME WEATHER
  },
  // Value block returning the area code for a province and district.
  get_korea_area_code: {
    module: 'weather', kind: 'value',
    slots: ['field', 'field'], // STATE SUB_LOC
  },
  // Translate (papago). Entry files these under AI, so they go to aiUtilizeBlocks.
  get_translated_string: {
    module: 'translate', kind: 'value', ai: true,
    slots: ['field', 'value', 'field'], // SOURCE TEXT TARGET
  },
  check_language: {
    module: 'translate', kind: 'value', ai: true,
    slots: ['value'], // TEXT
  },
  // Speech recognition (`AI_UTILIZE_BLOCK.audio`).
  check_microphone: {
    module: 'audio', kind: 'boolean', ai: true,
    slots: [],
  },
  get_microphone_volume: {
    module: 'audio', kind: 'value', ai: true,
    slots: [],
  },
  speech_to_text_convert: {
    module: 'audio', kind: 'statement', ai: true, indicator: true,
    slots: ['field'], // LANG
  },
  timed_speech_to_text_convert: {
    module: 'audio', kind: 'statement', ai: true, indicator: true,
    slots: ['value', 'field'], // TIME LANG
  },
  set_visible_speech_to_text: {
    module: 'audio', kind: 'statement', ai: true, indicator: true,
    slots: ['field'], // ACTION
  },
  speech_to_text_get_value: {
    module: 'audio', kind: 'value', ai: true,
    slots: [],
  },
};

/**
 * Definition for an expansion block name, or null.
 *
 * @param name - block identifier
 * @returns definition or null
 *
 * @example
 * expansionBlock("get_weather_data"); // { module: 'weather', kind: 'value', slots: ['field', 'field', 'field'] }
 * expansionBlock("unknown_block"); // null
 */
export function expansionBlock(name: string): ExpansionBlock | null {
  return Object.hasOwn(EXPANSION_BLOCKS, name)
    ? (EXPANSION_BLOCKS as Record<string, ExpansionBlock>)[name]!
    : null;
}
