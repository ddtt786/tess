/**
 * @fileoverview Draws two-point brush strokes as one quad mesh written into a reused buffer.
 * Longer strokes stay with `Graphics` for Entry's miter joins.
 */
import { Mesh, MeshGeometry, Texture, type Container } from 'pixi.js';
import type { Stroke } from '../runtime/model.ts';
import { quadIndices, writeQuads } from './segment-geometry.ts';

/** Below this many segments the mesh costs more than the path it replaces. */
export const SEGMENT_FLOOR = 16;

/** Room the first buffer is made with, so a growing pen stops re-making it. */
const FIRST_ROOM = 256;

export { isSegment } from './segment-geometry.ts';

export class SegmentBatch {
  private readonly parent: Container;
  private mesh: Mesh | null = null;
  private positions: Float32Array = new Float32Array(0);
  private room = 0;
  private drawn = 0;

  constructor(parent: Container) {
    this.parent = parent;
  }

  /**
   * Lays `pieces[from…to)` down as one quad each. The stroke's own y is flipped
   * on the way in, the way the path `traceFlipped` does it. Anything shorter
   * than two points draws nothing and is stepped over.
   */
  set(
    pieces: Stroke[],
    from: number,
    to: number,
    thickness: number,
    color: number,
    alpha: number,
  ): void {
    if (to - from > this.room) {
      this.remake(to - from);
    }
    const positions = this.positions;
    const count = writeQuads(pieces, from, to, thickness, positions);
    // Corners left over from a longer frame are folded onto one point, which
    // covers nothing; only the stretch that was used last time needs clearing.
    if (this.drawn > count) {
      positions.fill(0, count * 8, this.drawn * 8);
    }
    this.drawn = count;
    const mesh = this.mesh!;
    mesh.geometry.getBuffer('aPosition').update();
    mesh.tint = color;
    mesh.alpha = alpha;
    mesh.visible = true;
  }

  hide(): void {
    if (this.mesh) {
      this.mesh.visible = false;
    }
  }

  /** Makes a bigger mesh. The old one goes whole, geometry and all. */
  private remake(count: number): void {
    const room = Math.max(count, this.room * 2, FIRST_ROOM);
    const positions = new Float32Array(room * 8);
    const uvs = new Float32Array(room * 8);
    const indices = quadIndices(room);
    const mesh = new Mesh({
      geometry: new MeshGeometry({ positions, uvs, indices }),
      texture: Texture.WHITE,
    });
    this.mesh?.destroy({ children: true });
    this.parent.addChild(mesh);
    this.mesh = mesh;
    this.positions = positions;
    this.room = room;
    this.drawn = 0;
  }
}
