/**
 * @fileoverview Splits brush fill paths into trapezoids by the nonzero winding rule,
 * which PIXI's earcut triangulation does not follow for self-crossing paths.
 */

/** Point count above which scanning is skipped and the path goes to PIXI as is. */
const MAX_POINTS = 8192;

/** Distance treated as the same point; far below one stage pixel. */
const EPSILON = 1e-9;

interface Edge {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** +1 going down, -1 going up: the winding direction. */
  dir: number;
}

/** Edges of the closed path, minus horizontal ones, which meet no scanline (their y bounds bands). */
function edgesOf(points: number[]): Edge[] {
  const edges: Edge[] = [];
  const count = points.length / 2;
  for (let at = 0; at < count; at += 1) {
    const next = (at + 1) % count;
    const x0 = points[at * 2]!;
    const y0 = points[at * 2 + 1]!;
    const x1 = points[next * 2]!;
    const y1 = points[next * 2 + 1]!;
    if (y0 === y1) continue;
    edges.push({ x0, y0, x1, y1, dir: y1 > y0 ? 1 : -1 });
  }
  return edges;
}

/** x where the edge crosses y; the caller guarantees y is within the edge. */
function xAt(edge: Edge, y: number): number {
  return edge.x0 + ((edge.x1 - edge.x0) * (y - edge.y0)) / (edge.y1 - edge.y0);
}

/** Whether the edge spans this band; bands end at vertices, so none breaks inside. */
function spans(edge: Edge, top: number, bottom: number): boolean {
  return Math.min(edge.y0, edge.y1) <= top && Math.max(edge.y0, edge.y1) >= bottom;
}

/**
 * Whether edges keep their left-right order across the band; straight segments meet at most once,
 * so an unchanged order means no crossing and pairing is skipped.
 */
function keepsOrder(edges: Edge[], top: number, bottom: number): boolean {
  const byTop = edges.map((edge, at) => at).sort((a, b) => xAt(edges[a]!, top) - xAt(edges[b]!, top));
  const byBottom = edges
    .map((edge, at) => at)
    .sort((a, b) => xAt(edges[a]!, bottom) - xAt(edges[b]!, bottom));
  return byTop.every((at, index) => at === byBottom[index]);
}

/** y values where two edges actually cross inside the band, excluding touching endpoints. */
function crossingsIn(edges: Edge[], top: number, bottom: number): number[] {
  if (keepsOrder(edges, top, bottom)) return [];
  const found: number[] = [];
  for (let a = 0; a < edges.length; a += 1) {
    const first = edges[a]!;
    const ax = first.x1 - first.x0;
    const ay = first.y1 - first.y0;
    for (let b = a + 1; b < edges.length; b += 1) {
      const second = edges[b]!;
      const bx = second.x1 - second.x0;
      const by = second.y1 - second.y0;
      const denominator = ax * by - ay * bx;
      if (Math.abs(denominator) < EPSILON) continue;
      const dx = second.x0 - first.x0;
      const dy = second.y0 - first.y0;
      const t = (dx * by - dy * bx) / denominator;
      const u = (dx * ay - dy * ax) / denominator;
      if (t <= EPSILON || t >= 1 - EPSILON) continue;
      if (u <= EPSILON || u >= 1 - EPSILON) continue;
      const y = first.y0 + ay * t;
      if (y > top + EPSILON && y < bottom - EPSILON) found.push(y);
    }
  }
  return found.sort((a, b) => a - b);
}

/** Spans of nonzero winding in one band, as left/right edge pairs. */
function insideSpans(edges: Edge[], y: number): { left: Edge; right: Edge }[] {
  const hits = edges.map((edge) => ({ x: xAt(edge, y), edge }));
  hits.sort((a, b) => a.x - b.x);

  const found: { left: Edge; right: Edge }[] = [];
  let winding = 0;
  for (let at = 0; at < hits.length - 1; at += 1) {
    winding += hits[at]!.edge.dir;
    if (winding !== 0) found.push({ left: hits[at]!.edge, right: hits[at + 1]!.edge });
  }
  return found;
}

/**
 * Trapezoids equal to filling the path by nonzero, or `null` when it cannot be split or is empty
 * (the caller then passes the path as is).
 *
 * @param points closed path as `[x, y, x, y, …]`
 * @example
 * nonzeroParts([0, 0, 10, 0, 10, 10, 0, 10]); // [[0,0, 10,0, 10,10, 0,10]]
 */
export function nonzeroParts(points: number[]): number[][] | null {
  if (points.length < 6 || points.length > MAX_POINTS * 2) return null;
  const edges = edgesOf(points);
  if (edges.length < 2) return null;

  // Band bounds are every vertex y; edges do not break between them.
  const rows: number[] = [];
  for (let at = 1; at < points.length; at += 2) rows.push(points[at]!);
  rows.sort((a, b) => a - b);

  const parts: number[][] = [];
  for (let at = 0; at < rows.length - 1; at += 1) {
    const top = rows[at]!;
    const bottom = rows[at + 1]!;
    if (bottom - top < EPSILON) continue;
    const crossing = edges.filter((edge) => spans(edge, top, bottom));
    if (crossing.length === 0) continue;

    // Crossings swap left-right order, so bands are split again at each crossing height;
    // each span is then a single trapezoid.
    const cuts = [top, ...crossingsIn(crossing, top, bottom), bottom];
    for (let cut = 0; cut < cuts.length - 1; cut += 1) {
      const from = cuts[cut]!;
      const to = cuts[cut + 1]!;
      if (to - from < EPSILON) continue;
      for (const span of insideSpans(crossing, (from + to) / 2)) {
        parts.push([
          xAt(span.left, from), from,
          xAt(span.right, from), from,
          xAt(span.right, to), to,
          xAt(span.left, to), to,
        ]);
      }
    }
  }
  return parts.length > 0 ? parts : null;
}

/**
 * Whether to split this fill path before PIXI. Boost mode selects Entry's WebGL renderer
 * (`GEHelper.isWebGL`), which fills with PIXI too, so boost passes paths unsplit.
 *
 * @example
 * fillParts([0, 0, 20, 20, 20, 0, 0, 20], true); // null: boost keeps PIXI's fill
 */
export function fillParts(points: number[], boost: boolean): number[][] | null {
  return boost ? null : nonzeroParts(points);
}
