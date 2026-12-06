/**
 * @fileoverview Entry's expansion blocks that answer from `/api/expansionBlock/…`: weather,
 * festival, disaster alerts, behaviour conduct and emergency action guidelines. Each answer is
 * worked out the way the block's `func` does it, defaults included.
 */
import { FESTIVAL_AREAS, WEATHER_AREAS } from './expansion-areas.ts';

/** Fetches one expansion api path; resolves with the parsed json, rejects on any failure. */
export interface ExpansionApi {
  get(path: string): Promise<unknown>;
}

type Value = string | number | boolean;
type Json = any;

/** `Lang.Blocks.no_data`. */
const NO_DATA = '정보없음';
/** `Lang.Blocks.deprecated`. */
const DEPRECATED = '더 이상 사용되지 않는 블록입니다. 블록을 새로 추가해 주세요.';
/** `locationData.initialData[1]`: the district choice meaning the whole province. */
const WHOLE_PROVINCE = 'all';

/** `EXPANSION_BLOCK.weather.defaultData`. */
const WEATHER_DEFAULT: Record<string, Value> = {
  max_temp: 0, min_temp: 0, sky: '구름조금', sky_code: '2', winddir: 'W', windspd: 0,
  rain: 0, rain_p: 0, humidity: 0, locationCode: '1100000000',
  updated: '2018-09-05T03:27:42.804Z', rainAmt: 0, temp: 0, pm10: 0, pm10_s: '좋음',
};

/** `weather.propertyMap` (by date and now) and `propertyHourMap` (by hour). */
const WEATHER_FIELDS: Record<string, string> = {
  the_lowest_temperature: 'min_temp', the_highest_temperature: 'max_temp', humidity: 'humidity',
  precipitation: 'rain', precipitation_probability: 'rain_p', wind_speed: 'windspd',
  temperature: 'temp', concentration_of_fine_dust: 'pm10',
};
const WEATHER_HOUR_FIELDS: Record<string, string> = {
  ...WEATHER_FIELDS, precipitation: 'rainAmt', precipitation_probability: 'rain',
};

/** `weather.checkWeather` sky codes. */
const SKY_CODES: Record<string, string> = {
  1: 'sunny', 2: 'partly_cloudy', 3: 'cloudy', 4: 'rainy', 5: 'snowy', 6: 'sleet', 7: 'rainy',
  8: 'snowy', 9: 'cloudy', 10: 'rainy', 11: 'cloudy', 12: 'rainy', 13: 'rainy', 14: 'snowy',
  15: 'sleet', 16: 'cloudy', 17: 'rainy', 18: 'rainy', 19: 'snowy', 20: 'sleet',
  21: 'mostly_cloudy', 22: 'cloudy',
};

/** `weather.checkFineDust` bands, in order. */
const FINE_DUST: Array<[string, number, number]> = [
  ['good', 0, 30], ['normal', 31, 80], ['bad', 81, 150], ['very_bad', 150, 9999],
];

/** `weather.getDate` offsets. */
const DAY_OFFSETS: Record<string, number> = {
  yesterday: -1, today: 0, tomorrow: 1, After_2_days: 2, After_3_days: 3,
  After_4_days: 4, After_5_days: 5, After_6_days: 6,
};

/** `festival.monthMap` (the February key carries Entry's trailing space). */
const MONTHS: Record<string, number> = {
  January: 1, 'Febuary ': 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8,
  September: 9, October: 10, November: 11, December: 12,
};

/** `festival.infoTypeMap`. */
const FESTIVAL_FIELDS: Record<string, string> = {
  title: 'title', address: 'addr1', start_date: 'eventstartdate', end_date: 'eventenddate',
  coordinatex: 'mapx', coordinatey: 'mapy', area: 'sigungucode', homepage: 'homepage',
  overview: 'overview',
};

/** `EMERGENCY_CATEGORY_MAP` of the disaster alert blocks. */
const ALERT_STEPS: Record<string, string> = { info: '안전안내', exigency: '위급재난', urgency: '긴급재난' };

/** Guideline groups by block: natural, social, safety accident. */
const GUIDELINE_GROUP: Record<string, string> = {
  count_disaster_guideline: '01', get_disaster_guideline: '01',
  count_social_disaster_guideline: '02', get_social_disaster_guideline: '02',
  count_safety_accident_guideline: '03', get_safety_accident_guideline: '03',
};

/** Behaviour conduct `apiType` by block. */
const BEHAVIOR_GROUP: Record<string, string> = {
  count_disaster_behavior: '01', get_disaster_behavior: '01',
  count_lifeSafety_behavior: '03', get_lifeSafety_behavior: '03',
};

/** Block types answered here. */
export const EXPANSION_API_BLOCKS = new Set([
  'check_city_weather', 'check_city_finedust', 'get_city_weather_data', 'get_current_city_weather_data',
  'get_today_city_temperature', 'check_weather', 'check_finedust', 'get_weather_data',
  'get_current_weather_data', 'get_today_temperature', 'get_cur_weather', 'get_cur_wind',
  'get_cur_weather_data', 'check_cur_weather', 'check_cur_finddust', 'get_day_weather',
  'get_day_weather_data', 'check_day_weather', 'get_time_weather', 'get_time_weather_data',
  'check_time_weather', 'count_festival', 'get_festival_info', 'count_disaster_alert',
  'get_disaster_alert', 'check_disaster_alert', ...Object.keys(GUIDELINE_GROUP), ...Object.keys(BEHAVIOR_GROUP),
]);

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function ymd(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

/** `Entry.Utils.extractTextFromHTML`. */
export function textOfHtml(html: string): string {
  if (typeof DOMParser === 'function') {
    return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
  }
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
      if (name[0] === '#') {
        const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return entities[name.toLowerCase()] ?? whole;
    });
}

/** Area code of `get_korea_area_code` / `weather.getCityCode`; null where Entry finds none. */
export function koreaAreaCode(state: string, sub: string): string | null {
  const area = WEATHER_AREAS[state];
  if (!area) return null;
  return sub === WHOLE_PROVINCE ? area.code : (area.sub[sub] ?? null);
}

/**
 * Answers the api blocks for one runner. Answers are kept per request like Entry's memoized
 * `callApi`, and any failed request drops them all, as Entry does.
 */
export class ExpansionBlocks {
  private cache = new Map<string, Promise<Json>>();
  /** `weather.apiFail`, by api type. */
  private failed: Record<string, boolean> = {};
  /** `weather.date`: fixed when the work loads. */
  private readonly loaded: Date;
  private readonly api: ExpansionApi | null;

  constructor(api: ExpansionApi | null, now: Date = new Date()) {
    this.api = api;
    this.loaded = now;
  }

  /** `callApi(key, …)`. */
  private request(key: string, path: string): Promise<Json> {
    if (!this.api) return Promise.reject(new Error('no api'));
    const known = this.cache.get(key);
    if (known) return known;
    const made = this.api.get(path).catch((error: unknown) => {
      this.cache = new Map();
      throw error;
    });
    this.cache.set(key, made);
    return made;
  }

  /** The block's answer; `args` are its params in Entry's order. */
  async call(type: string, args: unknown[]): Promise<Value> {
    const s = (index: number) => String(args[index] ?? '');
    switch (type) {
      // ----- weather, by province and district dropdowns -----
      case 'check_city_weather':
        return this.checkSky(await this.weather('week', this.area(s(1), s(2)), s(0)), s(3));
      case 'check_city_finedust':
        return this.checkDust(await this.weather('now', this.area(s(0), s(1)), null), s(2));
      case 'get_city_weather_data':
        return this.pick(await this.weather('week', this.area(s(1), s(2)), s(0)), WEATHER_FIELDS[s(3)]);
      case 'get_current_city_weather_data':
        return this.pick(await this.weather('now', this.area(s(0), s(1)), null), WEATHER_FIELDS[s(2)]);
      case 'get_today_city_temperature':
        return this.pick(await this.weather('hour', this.area(s(0), s(1)), this.hourKey(s(2))), 'temp');
      // ----- weather, by province dropdown -----
      case 'check_weather':
        return this.checkSky(await this.weather('week', this.province(s(1)), s(0)), s(2));
      case 'check_finedust':
        return this.checkDust(await this.weather('now', this.province(s(0)), null), s(1));
      case 'get_weather_data':
        return this.pick(await this.weather('week', this.province(s(1)), s(0)), WEATHER_FIELDS[s(2)]);
      case 'get_current_weather_data':
        return this.pick(await this.weather('now', this.province(s(0)), null), WEATHER_FIELDS[s(1)]);
      case 'get_today_temperature':
        return this.pick(await this.weather('hour', this.province(s(0)), this.hourKey(s(1))), 'temp');
      // ----- weather, by an area code value -----
      case 'get_cur_weather':
        return this.pick(await this.weather('now', s(0), null), 'sky');
      case 'get_cur_wind':
        return this.pick(await this.weather('now', s(0), null), 'winddir');
      case 'get_cur_weather_data':
        return this.pick(await this.weather('now', s(0), null), WEATHER_FIELDS[s(1)]);
      case 'check_cur_weather':
        return this.checkSky(await this.weather('now', s(0), null), s(1));
      case 'check_cur_finddust':
        return this.checkDust(await this.weather('now', s(0), null), s(1));
      case 'get_day_weather':
        return this.pick(await this.weather('week', s(1), s(0)), 'sky');
      case 'get_day_weather_data':
        return this.pick(await this.weather('week', s(1), s(0)), WEATHER_FIELDS[s(2)]);
      case 'check_day_weather':
        return this.checkSky(await this.weather('week', s(1), s(0)), s(2));
      case 'get_time_weather':
        return this.pick(await this.weather('hour', s(0), this.hourKey(s(1))), 'sky');
      case 'get_time_weather_data':
        return this.pick(await this.weather('hour', s(0), this.hourKey(s(1))), WEATHER_HOUR_FIELDS[s(2)]);
      case 'check_time_weather':
        return this.checkSky(await this.weather('hour', s(0), this.hourKey(s(1))), s(2));
      // ----- festival -----
      case 'count_festival':
        return this.festivalCount(s(0), s(1));
      case 'get_festival_info':
        return this.festivalInfo(s(0), s(1), s(2), s(3));
      // ----- disaster alert -----
      case 'count_disaster_alert':
        return this.alert('count', s(0), 0, '');
      case 'get_disaster_alert':
        return this.alert('get', s(0), Number(s(1)), s(2));
      case 'check_disaster_alert':
        return this.alert('exist', s(0), 0, '');
      default:
        if (GUIDELINE_GROUP[type]) {
          return this.guideline(GUIDELINE_GROUP[type], s(0), s(1), type.startsWith('get_') ? s(2) : null);
        }
        if (BEHAVIOR_GROUP[type]) {
          return this.behavior(BEHAVIOR_GROUP[type], s(0), s(1), type.startsWith('get_') ? s(2) : null);
        }
        return '';
    }
  }

  // --- weather ------------------------------------------------------------

  private province(state: string): string | null {
    return WEATHER_AREAS[state]?.code ?? null;
  }

  private area(state: string, sub: string): string | null {
    return koreaAreaCode(state, sub);
  }

  /** `weather.localDate` + the 3-hour slot; Entry moves 00 to 03. */
  private hourKey(time: string): string {
    const hour = time === '00' ? 3 : Number(time);
    return ymd(this.loaded) + pad2(hour - (hour % 3));
  }

  /** `weather.getDate`. */
  private dateKey(key: string | null): string {
    const date = new Date(this.loaded);
    date.setDate(date.getDate() + (DAY_OFFSETS[key ?? ''] ?? 0));
    return ymd(date);
  }

  /** `getData` / `getDataWithCityCode` with `resolveData`. */
  private async weather(type: 'week' | 'hour' | 'now', code: string | null, date: string | null): Promise<Record<string, Value>> {
    let body: Json;
    try {
      body = await this.request(`/api/expansionBlock/weather/${type}`, `/api/expansionBlock/weather/${type}`);
      this.failed[type] = false;
    } catch {
      this.failed[type] = true;
      return WEATHER_DEFAULT;
    }
    try {
      const data = body[code as string];
      const key = type === 'now' ? Object.keys(data)[0]! : type === 'hour' ? date! : this.dateKey(date);
      return data[key] || WEATHER_DEFAULT;
    } catch {
      return WEATHER_DEFAULT;
    }
  }

  private pick(data: Record<string, Value>, field: string | undefined): Value {
    const value = field === undefined ? undefined : data[field];
    return value ?? '';
  }

  /** `weather.checkWeather`: a failed week request reads as true. */
  private checkSky(data: Record<string, Value>, weather: string): boolean {
    if (this.failed.week) return true;
    const sky = SKY_CODES[String(data.sky_code)];
    return (sky ?? 'sunny') === weather;
  }

  /** `weather.checkFineDust`: a failed now request reads as true. */
  private checkDust(data: Record<string, Value>, band: string): boolean {
    if (this.failed.now) return true;
    const pm10 = Number(data.pm10);
    for (const [name, min, max] of FINE_DUST) {
      if (min <= pm10 && pm10 <= max) return name === band;
    }
    return band === 'very_bad';
  }

  // --- festival -----------------------------------------------------------

  private async festivalCount(location: string, month: string): Promise<Value> {
    const area = FESTIVAL_AREAS[location];
    if (!area) return 0;
    const query = `area=${area.code}&month=${MONTHS[month]}&list=N`;
    try {
      const body = await this.request(`festival-${query}`, `/api/expansionBlock/ko/festival?${encodeURI(query)}`);
      const total = body?.response?.body?.totalCount;
      return total ?? 0;
    } catch {
      return 0;
    }
  }

  private async festivalInfo(location: string, month: string, raw: string, type: string): Promise<Value> {
    const area = FESTIVAL_AREAS[location];
    const number = Number(raw);
    if (!area || !(number >= 1)) return NO_DATA;
    const slot = number % 10 || 10;
    const query = `area=${area.code}&month=${MONTHS[month]}&page=${Math.floor((number - 1) / 10 + 1)}`;
    let festival: Json = {};
    try {
      const body = await this.request(`festival-${query}`, `/api/expansionBlock/ko/festival?${encodeURI(query)}`);
      const items = body?.response?.body?.items?.item;
      festival = (Array.isArray(items) ? items[slot - 1] : items) ?? {};
    } catch {
      festival = {};
    }
    const field = FESTIVAL_FIELDS[type] ?? '';
    switch (type) {
      case 'area':
        return area.sub[Number(festival[field]) - 1] || NO_DATA;
      case 'homepage':
      case 'overview':
        return this.festivalDetail(festival.contentid, field);
      default:
        return festival[field] || NO_DATA;
    }
  }

  /** `getDetailInfo`: html fields come back as their text. */
  private async festivalDetail(contentid: unknown, field: string): Promise<Value> {
    if (contentid === undefined || contentid === null || !/^\d+$/.test(String(contentid))) return NO_DATA;
    try {
      const body = await this.request(`festival-detail-${contentid}`, `/api/expansionBlock/ko/festival/${contentid}`);
      let item = body?.response?.body?.items?.item;
      if (Array.isArray(item)) item = item[0];
      return item && item[field] ? textOfHtml(String(item[field])) : NO_DATA;
    } catch {
      return NO_DATA;
    }
  }

  // --- disaster alert -----------------------------------------------------

  /** `getDisasterAlert`: kept for the hour, like Entry's `disasterAlert-day-hour` key. */
  private async alert(command: 'count' | 'get' | 'exist', category: string, index: number, option: string): Promise<Value> {
    const now = new Date();
    try {
      const body = await this.request(`disasterAlert-${now.getDay()}-${now.getHours()}`, '/api/expansionBlock/disasterAlert');
      let items: Json[] = Array.isArray(body?.body) ? body.body : [];
      const step = ALERT_STEPS[category];
      if (step) items = items.filter((item) => item?.EMRG_STEP_NM === step);
      if (command === 'count') return items.length;
      if (command === 'exist') return items.length > 0;
      const value = items[index - 1]?.[option];
      if (!value) return '';
      return option === 'REG_YMD' ? new Date(value).toLocaleString() : value;
    } catch {
      return command === 'count' ? 0 : command === 'exist' ? false : '';
    }
  }

  // --- guidelines and behaviour conduct ----------------------------------

  private async guideline(group: string, category: string, sub: string, index: string | null): Promise<Value> {
    if (!/^\d+$/.test(category)) return index === null ? 0 : NO_DATA;
    try {
      const body = await this.request(`emergencyActionGuidelines-${group}-${category}`, `/api/expansionBlock/emergencyActionGuidelines/${group}/${category}`);
      const items = (body.body as Json[]).filter((item) => Object.hasOwn(item, 'actRmks') && item.safety_cate3 == sub);
      return !index ? items.length : items[Number(index) - 1].actRmks;
    } catch {
      return index === null ? 0 : NO_DATA;
    }
  }

  private async behavior(group: string, category: string, sub: string, index: string | null): Promise<Value> {
    if (!/^\d+$/.test(category)) return index === null ? 0 : DEPRECATED;
    try {
      const body = await this.request(`behaviorConduct-${group}/${category}`, `/api/expansionBlock/behaviorConduct/${group}/${category}`);
      const items = (body.response.body.items.item as Json[]).filter((item) => Object.hasOwn(item, 'actRmks') && item.safetyCate3 == sub);
      return !index ? items.length : items[Number(index) - 1].actRmks;
    } catch {
      return index === null ? 0 : DEPRECATED;
    }
  }
}
