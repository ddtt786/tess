/**
 * @fileoverview How sharp the things that go through a texture are drawn.
 *
 * A png costume goes to the screen as it is, but a text box and a vector costume
 * are baked into a texture first, and a texture is only as sharp as it was baked.
 * The size the canvas draws them at is what decides that — see AI_TESSVM.md 12.
 */

/**
 * Ceiling on how many texture pixels go on one stage pixel. The stage already
 * asks for about 1.3 at the default size on a plain screen, around 3 in a retina
 * window, and reaches this full screen on a large display.
 */
export const MAX_SHARPNESS = 8;
/** Fewest canvas pixels across the stage is drawn with: HD. */
export const MIN_CANVAS_WIDTH = 1280;
/** Fewest canvas pixels across once the stage is shown HD wide or more (full screen): full HD. */
export const FULLSCREEN_CANVAS_WIDTH = 1920;
/** Least sharpness a text box is drawn with, whatever the canvas is doing. */
export const MIN_TEXT_SHARPNESS = 2;
/**
 * Least sharpness a vector costume is rasterised with. That extra detail is the
 * only reason to keep the vector at all; at 1× it carries the same as the raster
 * beside it and the canvas round trip only loses.
 */
export const MIN_SVG_SHARPNESS = 3;
/**
 * Vectors have no fixed sharpness cap: they target 1:1 screen pixels, limited only by the
 * pixel caps below and the whole-work budget.
 */
/** Largest draw scale a costume's sharpness follows; above 4× the pixel caps take over. */
export const MAX_SVG_SCALE = 4;
/**
 * Minimum long side of a vector texture, so small icons survive being enlarged;
 * still subject to the whole-work budget.
 */
export const MIN_SVG_SIDE = 960;
/**
 * No texture may go past this on a side. It is the size every webgl
 * implementation is required to allow; asking for more fails the upload, and a
 * failed upload takes the whole renderer down rather than one costume.
 */
export const MAX_TEXTURE_SIDE = 4096;
/** And no vector costume past this many pixels — 16MB of texture. */
export const MAX_SVG_PIXELS = 2048 * 2048;
/**
 * Ceiling on the texture pixels every vector costume of one work takes together
 * — 256MB, four bytes to a pixel. A work carrying hundreds of full-stage
 * drawings would otherwise ask for gigabytes, and a card that cannot hold them
 * spends every frame moving textures instead of drawing.
 */
export const SVG_PIXEL_BUDGET = 64 * 1024 * 1024;

export interface Area {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * The part of a drawing that lands on a stage of this size, centred on the
 * origin; null when none of it does.
 */
export function onStage(drawing: Area, width: number, height: number): Area | null {
  const minX = Math.max(drawing.minX, -width / 2);
  const minY = Math.max(drawing.minY, -height / 2);
  const maxX = Math.min(drawing.maxX, width / 2);
  const maxY = Math.min(drawing.maxY, height / 2);
  return maxX > minX && maxY > minY ? { minX, minY, maxX, maxY } : null;
}

/** Stepping in halves keeps a texture from being baked again for every pixel. */
const stepped = (value: number) => Math.ceil(value * 2) / 2;

/**
 * Sharpness for a text box. `longest` is the text's own longest side in stage
 * units, which does not move with the resolution, so it is what says how sharp
 * the texture can be before it stops fitting.
 */
export function textSharpness(displayScale: number, scale: number, longest: number): number {
  const wanted = Math.min(MAX_SHARPNESS, stepped(displayScale * Math.abs(scale)));
  const bySide = MAX_TEXTURE_SIDE / Math.max(longest, 1);
  return Math.min(Math.max(MIN_TEXT_SHARPNESS, wanted), bySide);
}

/**
 * Sharpness a vector costume of this nominal size is rasterised with.
 *
 * `budget` scales the wanted sharpness down where the work has more vectors
 * than the card should hold at once — see `svgBudgetScale`.
 * `scale` is the largest scale the work draws it at (1 = nominal size); pixel caps limit it.
 */
export function svgSharpness(
  displayScale: number,
  width: number,
  height: number,
  budget = 1,
  scale = 1,
): number {
  const w = Math.max(width, 1);
  const h = Math.max(height, 1);
  const drawn = Math.min(MAX_SVG_SCALE, Math.max(1, scale));
  // Target one texture pixel per screen pixel, with a 2× floor so it beats the png.
  const asked = Math.max(MIN_SVG_SHARPNESS, displayScale * drawn);
  const share = Math.min(1, budget);
  // Raise the long side to `MIN_SVG_SIDE`; small pictures would otherwise get tiny textures.
  const byFloor = MIN_SVG_SIDE / Math.max(w, h);
  const wanted = Math.max(stepped(asked * share), stepped(byFloor * share));
  const bySide = MAX_TEXTURE_SIDE / Math.max(w, h);
  const byArea = Math.sqrt(MAX_SVG_PIXELS / (w * h));
  // The caps come last: a drawing already past the texture limit is rasterised
  // smaller than its own size rather than not at all.
  return Math.min(Math.max(1, wanted), bySide, byArea);
}

/**
 * How far every vector costume has to come down for the work's textures to fit
 * the budget together. 1 while they already do.
 *
 * Sharpness squares into pixels, so the room left over is shared by taking the
 * root — twice the drawings means each is rasterised at 1/√2 the sharpness.
 */
export function svgBudgetScale(wantedPixels: number, budget = SVG_PIXEL_BUDGET): number {
  if (wantedPixels <= budget) {
    return 1;
  }
  return Math.sqrt(budget / wantedPixels);
}
