/**
 * Checks the table and chart popups (`packages/tessvm/src/web/chart-view.ts`): Entry's `ModalTable` /
 * `ModalChart` in the runner's paper-card look; loaded type-stripped on jsdom.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

interface ChartSpec {
  type: string;
  title: string;
  xIndex: number;
  yIndex: number;
  categoryIndexes: number[];
}

interface TableLike {
  name: string;
  fields: string[];
  rows: Array<Array<string | number>>;
  charts: ChartSpec[];
  revision?: number;
}

/** One single-series table with all four chart kinds. */
function sampleTable(): TableLike {
  return {
    name: '판매',
    fields: ['분기', '서울', '부산'],
    rows: [
      ['1분기', 120, 80],
      ['2분기', 90, 140],
      ['3분기', 150, 60],
    ],
    charts: [
      { type: 'bar', title: '막대 차트', xIndex: 0, yIndex: -1, categoryIndexes: [1, 2] },
      { type: 'line', title: '꺾은선 차트', xIndex: 0, yIndex: -1, categoryIndexes: [1, 2] },
      { type: 'pie', title: '원 차트', xIndex: 0, yIndex: 1, categoryIndexes: [] },
      { type: 'scatter', title: '점 차트', xIndex: 1, yIndex: 2, categoryIndexes: [] },
    ],
    revision: 0,
  };
}

/** Loads the popup on jsdom for a stage, with recorded run controls. */
function mountChart(t: any) {
  const dom = new JSDOM('<!doctype html><body><div id="stage"><div id="frame"></div></div></body>', {
    pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());

  const source = stripTypeScriptTypes(
    fs.readFileSync(path.join(root, 'packages/tessvm/src/web/chart-view.ts'), 'utf-8'),
    { mode: 'strip' },
  );
  const sandbox: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    getComputedStyle: (element: unknown) => dom.window.getComputedStyle(element as Element),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    `${source.replace(/^export /gm, '')}\n`
      + 'this.mount = mountChartWindow; this.style = CHART_WINDOW_STYLE; this.tickStep = tickStep;',
    sandbox,
  );

  const frame = dom.window.document.getElementById('frame')!;
  const closed: number[] = [];
  const run = { stops: 0, paused: false };
  const controls = {
    stop: () => { run.stops += 1; },
    togglePause: () => { run.paused = !run.paused; },
    paused: () => run.paused,
  };
  const window_ = (sandbox.mount as Function)(frame, () => closed.push(1), controls) as {
    show(table: TableLike, chart: number): void;
    showTable(table: TableLike, tables?: TableLike[]): void;
    hide(): void;
    sync(): void;
    dispose(): void;
  };
  const document = dom.window.document;
  const find = (selector: string) => document.querySelector(selector);
  const all = (selector: string) => Array.from(document.querySelectorAll(selector));
  return {
    dom, frame, closed, run, chart: window_, find, all,
    sandbox,
    /** Plot shapes only, without grid lines and labels. */
    marks: (tag: string) => all(`.tessvm-chart-plot ${tag}`),
    press(type: string, on: Element) {
      const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
      on.dispatchEvent(event);
    },
  };
}

test('차트 창은 작품이 담은 글자를 마크업이 아니라 글자로만 넣는다', (t) => {
  const view = mountChart(t);
  const table = sampleTable();
  table.name = '<img src=x onerror="alert(1)">';
  table.fields = ['<i>분기</i>', '서울', '부산'];
  table.charts[0]!.title = '<script>alert(1)</script>';
  view.chart.show(table, 0);

  assert.equal(view.find('img'), null, '이름에 담긴 태그는 태그가 되지 않습니다');
  assert.equal(view.find('script'), null);
  assert.equal(view.find('.tessvm-chart-axis i'), null);
  assert.equal(view.find('.tessvm-chart-name')!.textContent, '차트 보기');
  assert.equal((view.find('.tessvm-chart-pick option') as HTMLOptionElement).textContent, '<script>alert(1)</script>');
  assert.match(view.find('.tessvm-chart-axis')!.textContent ?? '', /가로축<i>분기<\/i>/);
  assert.equal(view.find('.tessvm-chart-legend')!.textContent, '서울부산');
});

test('막대에 올리면 값이 뜨고, 그 글자도 마크업이 되지 않는다', (t) => {
  const view = mountChart(t);
  const table = sampleTable();
  table.rows[0]![0] = '<b>1분기</b>';
  view.chart.show(table, 0);

  const titles = view.all('.tessvm-chart-plot rect title').map((title) => title.textContent);
  assert.equal(titles[0], '<b>1분기</b> · 서울: 120');
  assert.equal(view.find('.tessvm-chart-plot b'), null);
});

test('창은 실행기의 종이 카드 모양을 쓰고, 표 창은 머리 아이콘과 필드 줄 표시가 다르다', (t) => {
  const view = mountChart(t);
  assert.match(view.sandbox.style as string, /#fbfaf4/, '종이 바탕');
  assert.doesNotMatch(view.sandbox.style as string, /#4f80ff/i, '엔트리의 파란 머리줄은 쓰지 않습니다');
  view.chart.show(sampleTable(), 0);
  assert.equal(view.find('.tessvm-chart-modal')!.classList.contains('is-table'), false);
  view.chart.showTable(sampleTable());
  assert.equal(view.find('.tessvm-chart-modal')!.classList.contains('is-table'), true);
  assert.equal(view.all('.tessvm-sheet tr.tessvm-sheet-fields').length, 1);
});

test('막대 차트는 줄마다 계열 수만큼 막대를 세운다', (t) => {
  const view = mountChart(t);
  view.chart.show(sampleTable(), 0);

  const bars = view.marks('rect');
  assert.equal(bars.length, 6, '세 줄 × 두 계열');
  // Series colours start from Entry's twelve.
  assert.deepEqual(
    [...new Set(bars.map((bar) => bar.getAttribute('fill')))],
    ['#10a878', '#e8673b'],
  );
  // Larger values give taller bars.
  const first = bars.filter((bar) => bar.getAttribute('fill') === '#10a878');
  assert.ok(
    Number(first[2]!.getAttribute('height')) > Number(first[1]!.getAttribute('height')),
    '150 이 90 보다 높습니다',
  );
  assert.ok(view.marks('line').length >= 2, '눈금 선');
  const ticks = view.all('.tessvm-chart-plot text').map((text) => text.textContent);
  assert.ok(ticks.includes('0') && ticks.includes('100'), `읽히는 눈금: ${ticks.join(',')}`);
  assert.ok(ticks.includes('1분기'), '가로축 이름');
});

test('꺾은선 차트는 계열마다 선을 하나씩 긋는다', (t) => {
  const view = mountChart(t);
  view.chart.show(sampleTable(), 1);

  const lines = view.marks('polyline');
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.getAttribute('points')!.split(' ').length, 3, '줄마다 꼭짓점 하나');
  assert.equal(lines[0]!.getAttribute('fill'), 'none');
  assert.equal(lines[1]!.getAttribute('stroke'), '#e8673b');
  assert.equal(view.marks('circle').length, 6, '꼭짓점마다 점');
  // Category axis: labels sit at slot centres, as billboard draws them.
  const ends = view.all('.tessvm-chart-plot text').filter((t) => t.textContent!.endsWith('분기'));
  assert.deepEqual(
    ends.map((text) => [text.textContent, text.getAttribute('text-anchor')]),
    [['1분기', 'middle'], ['2분기', 'middle'], ['3분기', 'middle']],
  );
});

test('원 차트는 가로축 값별로 합쳐 큰 것부터 부채꼴을 그린다', (t) => {
  const view = mountChart(t);
  const table = sampleTable();
  table.rows.push(['1분기', 10, 0]);
  view.chart.show(table, 2);

  const slices = view.marks('path');
  assert.equal(slices.length, 3);
  assert.deepEqual(
    slices.map((slice) => slice.getAttribute('fill')),
    ['#10a878', '#e8673b', '#7a4ce8'],
  );
  for (const slice of slices) {
    assert.match(slice.getAttribute('d') ?? '', /^M [\d.-]+ [\d.-]+ L [\d.-]+ [\d.-]+ A /);
  }
  // `getPieChart`: 3분기 150, 1분기 120 + 10, 2분기 90; no labels on slices.
  assert.equal(view.all('.tessvm-chart-plot text').length, 0);
  const side = view.find('.tessvm-chart-side') as HTMLElement;
  assert.equal(side.hidden, false);
  assert.equal(view.all('.tessvm-chart-side li').map((item) => item.textContent).join(','), '3분기,1분기,2분기');
  assert.equal(side.querySelector('strong')!.textContent, '총합370');
  assert.equal((view.find('.tessvm-chart-legend') as HTMLElement).hidden, true);
});

test('점 차트는 두 열을 가로·세로로 놓고 점을 찍는다', (t) => {
  const view = mountChart(t);
  view.chart.show(sampleTable(), 3);

  const dots = view.marks('circle');
  assert.equal(dots.length, 3);
  assert.equal(dots[0]!.getAttribute('fill'), '#10a878');
  // Seoul, the largest row (150), is rightmost.
  const xs = dots.map((dot) => Number(dot.getAttribute('cx')));
  assert.ok(xs[2]! > xs[0]! && xs[0]! > xs[1]!, `가로 자리: ${xs.join(',')}`);
  // The x axis is by value too, labelled at round numbers.
  const labels = view.all('.tessvm-chart-plot text:not([dominant-baseline])').map((text) => text.textContent);
  assert.equal(labels[0], '90');
  assert.equal(labels.at(-1), '150');
});

test('차트가 둘 이상이면 드롭다운으로 고를 수 있다', (t) => {
  const view = mountChart(t);
  view.chart.show(sampleTable(), 0);

  const pick = view.find('.tessvm-chart-pick') as HTMLSelectElement;
  assert.equal(pick.hidden, false);
  assert.deepEqual(
    Array.from(pick.options).map((option) => option.textContent),
    ['막대 차트', '꺾은선 차트', '원 차트', '점 차트'],
  );
  assert.equal(pick.value, '0');
  assert.equal(view.marks('rect').length, 6, '처음에는 막대 차트');

  pick.value = '2';
  view.press('change', pick);
  assert.equal(view.marks('rect').length, 0);
  assert.equal(view.marks('path').length, 3, '고른 원 차트로 바뀝니다');
  assert.equal((view.find('.tessvm-chart-side') as HTMLElement).hidden, false);
});

test('차트가 하나뿐이어도 Entry 처럼 드롭다운을 둔다', (t) => {
  const view = mountChart(t);
  const table = sampleTable();
  table.charts = [table.charts[0]!];
  view.chart.show(table, 0);
  const pick = view.find('.tessvm-chart-pick') as HTMLSelectElement;
  assert.equal(pick.hidden, false);
  assert.equal(pick.options.length, 1);
});

test('창을 열 때 고른 차트가 드롭다운에도 그대로 뜬다', (t) => {
  const view = mountChart(t);
  view.chart.show(sampleTable(), 1);
  assert.equal((view.find('.tessvm-chart-pick') as HTMLSelectElement).value, '1');
  assert.equal(view.marks('polyline').length, 2, '꺾은선 차트');
  // An unknown number picks the nearest existing chart.
  view.chart.show(sampleTable(), 9);
  assert.equal((view.find('.tessvm-chart-pick') as HTMLSelectElement).value, '3');
});

test('닫기 단추는 창을 내려 달라고 알린다', (t) => {
  const view = mountChart(t);
  view.chart.show(sampleTable(), 0);
  assert.equal((view.find('.tessvm-chart') as HTMLElement).hidden, false);

  view.press('click', view.find('.tessvm-chart-close')!);
  assert.equal(view.closed.length, 1, '창을 내리는 것은 실행기가 정합니다');

  view.chart.hide();
  assert.equal((view.find('.tessvm-chart') as HTMLElement).hidden, true);
  assert.equal(view.marks('rect').length, 0);
});

/** Like Entry's modal, presses on the window do not reach the stage behind. */
test('창 위의 누름은 무대로 새지 않는다', (t) => {
  const view = mountChart(t);
  view.chart.show(sampleTable(), 0);
  const stage = view.dom.window.document.getElementById('stage')!;
  let heard = 0;
  view.dom.window.document.addEventListener('pointerdown', () => {
    heard += 1;
  });

  view.press('pointerdown', view.find('.tessvm-chart-modal')!);
  assert.equal(heard, 0);

  view.chart.hide();
  view.press('pointerdown', stage);
  assert.equal(heard, 1, '창이 내려간 뒤에는 무대가 받습니다');
});

test('열려 있는 동안 표가 바뀌면 다시 그린다', (t) => {
  const view = mountChart(t);
  const table = sampleTable();
  view.chart.show(table, 0);
  assert.equal(view.marks('rect').length, 6);

  view.chart.sync();
  assert.equal(view.marks('rect').length, 6, '바뀐 것이 없으면 그대로 둡니다');

  table.rows.push(['4분기', 200, 30]);
  table.revision = 1;
  view.chart.sync();
  assert.equal(view.marks('rect').length, 8, '늘어난 줄이 따라옵니다');
});

test('그릴 것이 없는 차트는 그렇다고 알린다', (t) => {
  const view = mountChart(t);
  const table = sampleTable();
  table.rows = [];
  view.chart.show(table, 0);
  assert.equal(view.find('.tessvm-chart-empty')!.textContent, '차트로 표현할 수 없습니다.');
  assert.equal(view.marks('rect').length, 0);
});

/** Ticks on 1/2/5 multiples, so lines fall on round numbers like 0, 10000, 20000. */
test('눈금 간격은 읽히는 수로 잡는다', (t) => {
  const view = mountChart(t);
  const step = view.sandbox.tickStep as (span: number, count: number) => number;
  assert.equal(step(31234, 4), 10000);
  assert.equal(step(8, 4), 2);
  assert.equal(step(0.4, 4), 0.1);
  assert.equal(step(0, 4), 1, '값이 하나뿐이어도 눈금은 있습니다');
});

test('표 창은 Entry 시트처럼 열 글자와 줄 번호를 붙이고 필드 줄을 1번으로 둔다', (t) => {
  const view = mountChart(t);
  const table = sampleTable();
  table.rows[0]![0] = '<img src=x>';
  view.chart.showTable(table);

  assert.equal(view.find('.tessvm-chart-name')!.textContent, '테이블 보기');
  assert.equal(view.find('img'), null);
  assert.deepEqual(view.all('.tessvm-sheet thead th').map((cell) => cell.textContent), ['', 'A', 'B', 'C']);
  const rows = view.all('.tessvm-sheet tbody tr').map((row) => Array.from(row.children).map((cell) => cell.textContent));
  assert.deepEqual(rows[0], ['1', '분기', '서울', '부산']);
  assert.deepEqual(rows[1], ['2', '<img src=x>', '120', '80']);
  assert.equal(rows.length, 4);
  assert.equal((view.find('.tessvm-chart-area') as HTMLElement).hidden, true, '차트 자리는 숨긴다');
  assert.equal((view.find('.tessvm-chart-sheet') as HTMLElement).hidden, false);
});

test('표 창은 보이는 줄만 그리고 드롭다운으로 다른 표로 바꾼다', (t) => {
  const view = mountChart(t);
  const big: TableLike = {
    name: '큰 표', fields: ['값'], rows: Array.from({ length: 5000 }, (_, index) => [index]), charts: [],
  };
  const small = sampleTable();
  view.chart.showTable(big, [small, big]);

  const drawn = view.all('.tessvm-sheet tbody tr:not(.tessvm-sheet-gap)');
  assert.ok(drawn.length > 10 && drawn.length < 60, `그린 줄: ${drawn.length}`);
  const pick = view.find('.tessvm-chart-pick') as HTMLSelectElement;
  assert.deepEqual(Array.from(pick.options).map((option) => option.textContent), ['판매', '큰 표']);
  assert.equal(pick.value, '1');

  pick.value = '0';
  view.press('change', pick);
  assert.deepEqual(view.all('.tessvm-sheet thead th').map((cell) => cell.textContent), ['', 'A', 'B', 'C']);
});

test('아래 단추는 작품을 정지하거나 일시정지한다', (t) => {
  const view = mountChart(t);
  view.chart.show(sampleTable(), 0);
  const pause = view.find('.tessvm-chart-pause')!;
  assert.equal(pause.textContent, '작품 일시정지');

  view.press('click', pause);
  assert.equal(view.run.paused, true);
  assert.equal(pause.textContent, '작품 다시 시작');

  view.press('click', view.find('.tessvm-chart-stop')!);
  assert.equal(view.run.stops, 1);
  assert.equal(view.closed.length, 1, '정지하면 창도 내린다');
});
