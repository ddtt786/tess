import test from 'node:test';
import assert from 'node:assert/strict';
import {
  History,
  IDENTITY,
  defaultBrushOptions,
  differenceRings,
  floodFill,
  matApply,
  matMultiply,
  matTranslate,
  parseColor,
  ringArea,
  ringToSmoothPathData,
  ringsToPathData,
  strokeOutline,
} from '@tess/painter';
import type { Matrix, Ring } from '@tess/painter';

const square = (x: number, y: number, size: number): Ring => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];

test('@tess/painter - stroke outline follows the samples', () => {
  const points = [
    { x: 10, y: 10, pressure: 0.5 },
    { x: 50, y: 20, pressure: 0.6 },
    { x: 90, y: 70, pressure: 0.7 },
  ];
  const outline = strokeOutline(points, defaultBrushOptions(8));
  assert.ok(outline.length > points.length * 2, 'outline wraps both sides of the stroke');
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  assert.ok(Math.min(...xs) < 10 && Math.max(...xs) > 90, 'covers the stroke horizontally');
  assert.ok(Math.min(...ys) < 10 && Math.max(...ys) > 70, 'covers the stroke vertically');
  assert.deepEqual(strokeOutline([], defaultBrushOptions(8)), []);
});

test('@tess/painter - smooth path data uses quadratic segments, not facets', () => {
  const ring: Ring = [
    [10, 10], [30, 12], [60, 20], [80, 40], [75, 45], [55, 25], [28, 18], [8, 15],
  ].map(([x, y]) => ({ x: x!, y: y! }));
  const d = ringToSmoothPathData(ring, true);
  assert.ok(d.startsWith('M '));
  assert.ok(d.includes('Q'));
  assert.ok(d.endsWith('Z'));
  assert.ok(!d.includes(' L '));
});

test('@tess/painter - translations from one base do not compound', () => {
  let last: Matrix = IDENTITY;
  for (let dx = 1; dx <= 50; dx += 1) {
    last = matMultiply(matTranslate(dx, dx * 2), IDENTITY);
  }
  assert.deepEqual(last, [1, 0, 0, 1, 50, 100]);
  assert.deepEqual(matApply(last, { x: 1, y: 1 }), { x: 51, y: 101 });
});

test('@tess/painter - erasing inside a shape keeps the hole', () => {
  const result = differenceRings([square(0, 0, 100)], [square(40, 40, 20)]);
  assert.equal(result.length, 2, 'outer ring and hole');
  const areas = result.map(ringArea).map(Math.abs).sort((a, b) => b - a);
  assert.deepEqual(areas, [10000, 400]);
  // The hole winds the other way, so non-zero filling leaves it empty.
  assert.ok(Math.sign(ringArea(result[0]!)) !== Math.sign(ringArea(result[1]!)));
  const d = ringsToPathData(result);
  assert.equal(d.match(/M/g)?.length, 2);
  assert.equal(d.match(/Z/g)?.length, 2);
});

test('@tess/painter - hex colours parse and flood fill stops at a border', () => {
  assert.deepEqual(parseColor('#6366f1'), { r: 99, g: 102, b: 241, a: 1 });
  assert.deepEqual(parseColor('transparent'), { r: 0, g: 0, b: 0, a: 0 });

  // 5x1 strip: white, white, black, white, white.
  const width = 5;
  const data = new Uint8ClampedArray(width * 4).fill(255);
  data.set([0, 0, 0, 255], 2 * 4);
  const image = { width, height: 1, data } as unknown as ImageData;
  assert.equal(floodFill(image, 0, 0, { r: 255, g: 0, b: 0, a: 1 }), true);
  const pixel = (i: number) => [...data.slice(i * 4, i * 4 + 4)];
  assert.deepEqual(pixel(0), [255, 0, 0, 255]);
  assert.deepEqual(pixel(1), [255, 0, 0, 255]);
  assert.deepEqual(pixel(2), [0, 0, 0, 255]);
  assert.deepEqual(pixel(3), [255, 255, 255, 255]);
});

test('@tess/painter - history undo and redo', () => {
  const changes: Array<{ canUndo: boolean; canRedo: boolean }> = [];
  const history = new History<string>({ limit: 10, onChange: (state) => changes.push(state) });
  history.reset('state 0');
  history.push('state 1');
  assert.equal(history.canUndo, true);
  assert.equal(history.undo(), 'state 0');
  assert.equal(history.canRedo, true);
  assert.equal(history.redo(), 'state 1');
  assert.equal(history.redo(), null);
  history.undo();
  history.push('state 2');
  assert.equal(history.canRedo, false, 'a new edit drops the redo branch');
  assert.deepEqual(changes.at(-1), { canUndo: true, canRedo: false });
});
