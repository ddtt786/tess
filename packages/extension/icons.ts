/**
 * @fileoverview Draws the toolbar icon (a square holding the wordmark's lowercase t) at the sizes the manifest asks for.
 *
 * A tiny PNG writer keeps the build free of an image dependency: one IHDR, one
 * deflated IDAT of 8-bit RGBA rows, one IEND.
 */
import zlib from 'node:zlib';
import { crc32 } from './pack.ts';

type Rgb = [number, number, number];

/** Square and t colours, and the t's lean in degrees (negative tips it left), for the runner on and off. */
const LOOKS: Record<'on' | 'off', { square: Rgb; t: Rgb; lean: number }> = {
  on: { square: [0x16, 0xd7, 0x99], t: [0x10, 0x23, 0x1c], lean: 0 },
  off: { square: [0xcb, 0xd0, 0xc4], t: [0x5e, 0x6b, 0x62], lean: -12 },
};
/** The t leans on the foot of its stem. */
const PIVOT_X = 26;
const PIVOT_Y = 100;
/** Samples per pixel side; smooths the t's edges. */
const SAMPLES = 4;
/** Gap between the tile edge and the square, as a fraction of the tile. */
const MARGIN = 1 / 16;

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, crc]);
}

function encodePng(size: number, rgba: Buffer): Buffer {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The square in the wordmark's glyph units: x -14..74, y 18..106. */
const SQUARE_X = -14;
const SQUARE_Y = 18;
const SQUARE_SIDE = 88;
const HALF_STROKE = 6;

interface Segment {
  ax: number; ay: number; bx: number; by: number;
  /** Flat (butt) cap at the start or end instead of a round join. */
  buttA: boolean; buttB: boolean;
}

/** The t's centrelines: stem with a cubic foot, then the crossbar. Butt caps on open ends. */
function tSegments(): Segment[] {
  const points: number[][] = [[26, 24], [26, 82]];
  for (let i = 1; i <= 16; i += 1) {
    const t = i / 16;
    const s = 1 - t;
    points.push([
      s * s * s * 26 + 3 * s * s * t * 26 + 3 * s * t * t * 30 + t * t * t * 38,
      s * s * s * 82 + 3 * s * s * t * 90 + 3 * s * t * t * 94 + t * t * t * 94,
    ]);
  }
  points.push([52, 94]);
  const segments: Segment[] = [];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [ax, ay] = points[i]!;
    const [bx, by] = points[i + 1]!;
    segments.push({ ax: ax!, ay: ay!, bx: bx!, by: by!, buttA: i === 0, buttB: i + 2 === points.length });
  }
  segments.push({ ax: 8, ay: 52, bx: 50, by: 52, buttA: true, buttB: true });
  return segments;
}

const T_SEGMENTS = tSegments();

function insideT(u: number, v: number): boolean {
  for (const s of T_SEGMENTS) {
    const dx = s.bx - s.ax;
    const dy = s.by - s.ay;
    const t = ((u - s.ax) * dx + (v - s.ay) * dy) / (dx * dx + dy * dy);
    if ((t < 0 && s.buttA) || (t > 1 && s.buttB)) continue;
    const k = Math.min(1, Math.max(0, t));
    if (Math.hypot(u - (s.ax + k * dx), v - (s.ay + k * dy)) <= HALF_STROKE) return true;
  }
  return false;
}

/** 0 outside the square, 1 on the square, 2 on the t; x and y are tile fractions. */
function sample(x: number, y: number, cos: number, sin: number): number {
  const fx = (x - MARGIN) / (1 - 2 * MARGIN);
  const fy = (y - MARGIN) / (1 - 2 * MARGIN);
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return 0;
  // Undo the lean: rotate the sample back around the pivot.
  const dx = SQUARE_X + fx * SQUARE_SIDE - PIVOT_X;
  const dy = SQUARE_Y + fy * SQUARE_SIDE - PIVOT_Y;
  return insideT(PIVOT_X + dx * cos + dy * sin, PIVOT_Y - dx * sin + dy * cos) ? 2 : 1;
}

export function icon(size: number, state: 'on' | 'off' = 'on'): Buffer {
  const { square, t, lean } = LOOKS[state];
  const cos = Math.cos((lean * Math.PI) / 180);
  const sin = Math.sin((lean * Math.PI) / 180);
  const rgba = Buffer.alloc(size * size * 4);
  const step = 1 / (size * SAMPLES);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let fill = 0;
      let ink = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const hit = sample((x * SAMPLES + sx + 0.5) * step, (y * SAMPLES + sy + 0.5) * step, cos, sin);
          if (hit > 0) fill += 1;
          if (hit === 2) ink += 1;
        }
      }
      const offset = (y * size + x) * 4;
      // The t lies inside the square, so its share is mixed over the square colour.
      const mix = fill > 0 ? ink / fill : 0;
      for (let channel = 0; channel < 3; channel += 1) {
        rgba[offset + channel] = Math.round(square[channel]! * (1 - mix) + t[channel]! * mix);
      }
      rgba[offset + 3] = Math.round((fill / (SAMPLES * SAMPLES)) * 255);
    }
  }
  return encodePng(size, rgba);
}
