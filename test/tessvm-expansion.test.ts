/**
 * Checks the expansion api blocks (`packages/tessvm/src/runtime/expansion.ts`) against Entry's
 * `block_expansion_*.js`: weather, festival, disaster alert, behaviour conduct and guidelines.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@tess/compiler';
import { Vm } from '@tess/vm';
import { ExpansionBlocks, koreaAreaCode, textOfHtml } from '../packages/tessvm/src/runtime/expansion.ts';

/** A fixed day: 2026-12-06. */
const NOW = new Date(2026, 11, 6, 15, 0, 0);
const SEOUL = '1100000000';
const JONGNO = '1111000000';

/** Answers from a table of paths; anything else fails like an http error. */
function fakeApi(answers: Record<string, unknown>) {
  const asked: string[] = [];
  return {
    asked,
    api: {
      async get(path: string) {
        asked.push(path);
        if (!(path in answers)) throw new Error('HTTP 400');
        return answers[path];
      },
    },
  };
}

const WEATHER = {
  '/api/expansionBlock/weather/week': {
    [SEOUL]: {
      20261206: { max_temp: 13, min_temp: 4, sky: '비', sky_code: '4', rain_p: 60, humidity: 70 },
      20261207: { max_temp: 9, min_temp: 1, sky: '맑음', sky_code: '1', rain_p: 0, humidity: 40 },
    },
    [JONGNO]: { 20261206: { max_temp: 12, sky_code: '21' } },
  },
  '/api/expansionBlock/weather/now': {
    [SEOUL]: { 202612060: { temp: 12, sky: '비', sky_code: '4', winddir: 'NE', pm10: '53' } },
  },
  '/api/expansionBlock/weather/hour': {
    [SEOUL]: { 2026120603: { temp: '5', sky: '흐림', rainAmt: '0.5', rain: '30' } },
  },
};

test('날씨 블록은 엔트리 응답에서 날짜·지역·항목을 골라 돌려준다', async () => {
  const blocks = new ExpansionBlocks(fakeApi(WEATHER).api, NOW);
  assert.equal(await blocks.call('get_weather_data', ['today', 'Seoul', 'the_highest_temperature']), 13);
  assert.equal(await blocks.call('get_weather_data', ['tomorrow', 'Seoul', 'precipitation_probability']), 0);
  assert.equal(await blocks.call('check_weather', ['today', 'Seoul', 'rainy']), true);
  assert.equal(await blocks.call('check_weather', ['tomorrow', 'Seoul', 'rainy']), false);
  assert.equal(await blocks.call('get_current_weather_data', ['Seoul', 'temperature']), 12);
  assert.equal(await blocks.call('check_finedust', ['Seoul', 'normal']), true, 'pm10 53 은 보통입니다');
  // District dropdowns; `all` means the whole province.
  assert.equal(await blocks.call('get_city_weather_data', ['today', 'Seoul', 'jongno_gu', 'the_highest_temperature']), 12);
  assert.equal(await blocks.call('check_city_weather', ['today', 'Seoul', 'jongno_gu', 'mostly_cloudy']), true);
  assert.equal(await blocks.call('get_city_weather_data', ['today', 'Seoul', 'all', 'humidity']), 70);
  // Area code values.
  assert.equal(await blocks.call('get_cur_weather', [SEOUL]), '비');
  assert.equal(await blocks.call('get_cur_wind', [SEOUL]), 'NE');
  assert.equal(await blocks.call('get_day_weather', ['tomorrow', SEOUL]), '맑음');
  // Hours: 00 reads as 03, and the hourly rain fields differ.
  assert.equal(await blocks.call('get_today_temperature', ['Seoul', '00']), '5');
  assert.equal(await blocks.call('get_time_weather', [SEOUL, '04']), '흐림');
  assert.equal(await blocks.call('get_time_weather_data', [SEOUL, '03', 'precipitation']), '0.5');
  assert.equal(await blocks.call('get_time_weather_data', [SEOUL, '03', 'precipitation_probability']), '30');
});

test('날씨를 못 받거나 없는 날이면 엔트리 기본값을 쓰고, 판단 블록은 참이 된다', async () => {
  const offline = new ExpansionBlocks(fakeApi({}).api, NOW);
  assert.equal(await offline.call('get_weather_data', ['today', 'Seoul', 'the_highest_temperature']), 0);
  assert.equal(await offline.call('get_cur_weather', [SEOUL]), '구름조금');
  assert.equal(await offline.call('check_weather', ['today', 'Seoul', 'snowy']), true);
  assert.equal(await offline.call('check_finedust', ['Seoul', 'bad']), true);
  const online = new ExpansionBlocks(fakeApi(WEATHER).api, NOW);
  assert.equal(await online.call('get_weather_data', ['After_6_days', 'Seoul', 'humidity']), 0);
  assert.equal(await online.call('check_weather', ['After_6_days', 'Seoul', 'partly_cloudy']), true, '기본 하늘은 구름조금');
  assert.equal(await new ExpansionBlocks(null, NOW).call('get_cur_wind', [SEOUL]), 'W');
});

test('같은 요청은 한 번만 보내고, 실패하면 모아 둔 답을 버린다', async () => {
  const { api, asked } = fakeApi(WEATHER);
  const blocks = new ExpansionBlocks(api, NOW);
  await blocks.call('get_weather_data', ['today', 'Seoul', 'humidity']);
  await blocks.call('get_weather_data', ['tomorrow', 'Seoul', 'humidity']);
  assert.deepEqual(asked, ['/api/expansionBlock/weather/week']);
  await blocks.call('count_disaster_alert', ['all']);
  await blocks.call('get_weather_data', ['today', 'Seoul', 'humidity']);
  assert.equal(asked.filter((path) => path.endsWith('/week')).length, 2);
});

test('지역 코드 블록은 도·시군구 고르기에서 날씨 코드를 낸다', () => {
  assert.equal(koreaAreaCode('Seoul', 'all'), SEOUL);
  assert.equal(koreaAreaCode('Seoul', 'jongno_gu'), JONGNO);
  assert.equal(koreaAreaCode('Nowhere', 'all'), null);
});

test('행사 블록은 지역·달로 개수와 n번째 행사 정보를 찾는다', async () => {
  const list = (items: unknown) => ({ response: { body: { items: { item: items }, totalCount: 12 } } });
  const { api, asked } = fakeApi({
    '/api/expansionBlock/ko/festival?area=1&month=12&list=N': list([]),
    '/api/expansionBlock/ko/festival?area=1&month=12&page=1': list([
      { title: '빛 축제', addr1: '종로', eventstartdate: '20261211', sigungucode: '23', contentid: '77' },
    ]),
    '/api/expansionBlock/ko/festival?area=1&month=12&page=2': list({ title: '열한 번째', sigungucode: '99' }),
    '/api/expansionBlock/ko/festival/77': { response: { body: { items: { item: [{ overview: '<b>밤</b>&amp;낮' }] } } } },
  });
  const blocks = new ExpansionBlocks(api, NOW);
  assert.equal(await blocks.call('count_festival', ['Seoul', 'December']), 12);
  assert.equal(await blocks.call('get_festival_info', ['Seoul', 'December', '1', 'title']), '빛 축제');
  assert.equal(await blocks.call('get_festival_info', ['Seoul', 'December', '1', 'area']), '종로구');
  assert.equal(await blocks.call('get_festival_info', ['Seoul', 'December', '1', 'start_date']), '20261211');
  assert.equal(await blocks.call('get_festival_info', ['Seoul', 'December', '1', 'overview']), '밤&낮');
  assert.equal(await blocks.call('get_festival_info', ['Seoul', 'December', '11', 'title']), '열한 번째');
  assert.equal(await blocks.call('get_festival_info', ['Seoul', 'December', '11', 'area']), '정보없음');
  assert.equal(await blocks.call('get_festival_info', ['Seoul', 'December', '0', 'title']), '정보없음');
  assert.ok(!asked.some((path) => path.includes('undefined')));
});

test('재난문자 블록은 단계로 거르고, 받지 못하면 0·거짓·빈 글자다', async () => {
  const body = { body: [
    { MSG_CN: '호우 경보', EMRG_STEP_NM: '안전안내', RCPTN_RGN_NM: '서울' },
    { MSG_CN: '지진', EMRG_STEP_NM: '긴급재난' },
  ] };
  const blocks = new ExpansionBlocks(fakeApi({ '/api/expansionBlock/disasterAlert': body }).api, NOW);
  assert.equal(await blocks.call('count_disaster_alert', ['all']), 2);
  assert.equal(await blocks.call('count_disaster_alert', ['urgency']), 1);
  assert.equal(await blocks.call('check_disaster_alert', ['exigency']), false);
  assert.equal(await blocks.call('get_disaster_alert', ['info', '1', 'RCPTN_RGN_NM']), '서울');
  assert.equal(await blocks.call('get_disaster_alert', ['all', '3', 'MSG_CN']), '');
  const offline = new ExpansionBlocks(fakeApi({}).api, NOW);
  assert.equal(await offline.call('count_disaster_alert', ['all']), 0);
  assert.equal(await offline.call('check_disaster_alert', ['all']), false);
  assert.equal(await offline.call('get_disaster_alert', ['all', '1', 'MSG_CN']), '');
});

test('국민행동요령은 세부 분류로 세고 n번째를 읽으며, 행동요령 블록은 서비스 종료 문구를 낸다', async () => {
  const blocks = new ExpansionBlocks(fakeApi({
    '/api/expansionBlock/emergencyActionGuidelines/01/01001': { body: [
      { actRmks: '- 대피합니다', safety_cate3: '01001002' },
      { actRmks: '- 듣습니다', safety_cate3: '01001002' },
      { actRmks: '- 다른 것', safety_cate3: '01001003' },
      { safety_cate3: '01001002' },
    ] },
    '/api/expansionBlock/behaviorConduct/01/01001': { message: 'deprecated' },
  }).api, NOW);
  assert.equal(await blocks.call('count_disaster_guideline', ['01001', '01001002']), 2);
  assert.equal(await blocks.call('get_disaster_guideline', ['01001', '01001002', '2']), '- 듣습니다');
  assert.equal(await blocks.call('get_disaster_guideline', ['01001', '01001002', '9']), '정보없음');
  assert.equal(await blocks.call('count_social_disaster_guideline', ['02001', '02001001']), 0);
  assert.equal(await blocks.call('count_disaster_behavior', ['01001', '01001001']), 0);
  assert.match(String(await blocks.call('get_disaster_behavior', ['01001', '01001001', '1'])), /더 이상 사용되지 않는/);
});

test('행사 개요의 html 은 글자만 남긴다', () => {
  assert.equal(textOfHtml('<p>가 <br/>나&lt;다&#65;</p>'), '가 나<다A');
});

test('컴파일한 작품에서 날씨 블록이 undefined 가 아니라 받은 값을 넣는다', async () => {
  const source = `
var 최고 = 0
var 비 = 0
var 코드 = 0
scene "s":
  object "o":
    when start do
      최고 = get_weather_data("today", "Seoul", "the_highest_temperature")
      비 = check_weather("today", "Seoul", "rainy")
      코드 = get_korea_area_code("Seoul", "jongno_gu")
    end
  end
end`;
  const result = compileProject(source, { path: 'test.tess' });
  assert.ok(result.project, result.errors[0]?.message);
  const vm = new Vm({ renderer: null, audio: null, expansionApi: fakeApi(WEATHER).api });
  (vm as unknown as { expansion: ExpansionBlocks }).expansion = new ExpansionBlocks(fakeApi(WEATHER).api, NOW);
  vm.load(result.project as unknown as never);
  assert.equal(vm.unknownBlocks.size, 0, [...vm.unknownBlocks.keys()].join());
  vm.start();
  for (let frame = 0; frame < 20; frame += 1) {
    vm.tick();
    await new Promise((resolve) => setImmediate(resolve));
  }
  const read = (name: string) => vm.variables.find((variable) => variable.name === name)!.getValue();
  assert.equal(read('최고'), 13);
  assert.equal(String(read('비')).toLowerCase(), 'true');
  assert.equal(read('코드'), JONGNO);
});
