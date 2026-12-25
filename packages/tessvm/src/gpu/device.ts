/** @fileoverview WebGL2 programs that compute one fragment per loop round into float textures. */
import type { GpuLoop } from './plan.ts';

export interface GpuList {
  /** Stands for the list across calls. */
  key: object;
  revision: number;
  length: number;
  /** Fills numbers into `out`; false when an item is not one. */
  fill(out: Float32Array): boolean;
}

/** A write site whose answers go straight into a list on the card. */
export interface Keep {
  list: GpuList;
  /** 0-based cell of the first round; the others follow it one by one. */
  first: number;
  /** Revision the list has on the card from then on. */
  tag: number;
}

export interface GpuProgram {
  /** Asks the driver; compiling goes on beside the page where the browser can. */
  state(): 'pending' | 'ready' | 'failed';
  /** One array per write site, null for a kept one; null when the card could not answer. */
  run(uniforms: Float32Array, size: { width: number; inner: number; total: number; seed: number },
    lists: GpuList[], keeps?: Array<Keep | null>): Array<Float32Array | null> | null;
  dispose(): void;
}

export interface GpuDevice {
  /** Most fragments one call may hold. */
  readonly capacity: number;
  readonly maxWidth: number;
  /** Why this card cannot hold a loop, or null. */
  refuses(loop: GpuLoop, uniforms: number): string | null;
  program(loop: GpuLoop): GpuProgram;
  /** The items the card holds for a list, which then count as `revision`. */
  fetch(key: object, revision: number): Float32Array | null;
  /** Draws the first `width * height` items of a list as colours. */
  picture(key: object, width: number, height: number): OffscreenCanvas | HTMLCanvasElement | null;
  dispose(): void;
}

const VERTEX = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`;

/** Lays the answers of a loop out in rows of a list. `P`: first cell, rounds, answers across, list row length. */
const COPY = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D FROM;
uniform ivec4 P;
out float O;
void main() {
  int turn = int(gl_FragCoord.y) * P.w + int(gl_FragCoord.x) - P.x;
  if (turn < 0 || turn >= P.y) discard;
  O = texelFetch(FROM, ivec2(turn % P.z, turn / P.z), 0).r;
}`;

/** `red * 65536 + green * 256 + blue`, top row first. `P`: picture size, items, list row length. */
const PICTURE = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D FROM;
uniform ivec4 P;
out vec4 O;
void main() {
  int cell = (P.y - 1 - int(gl_FragCoord.y)) * P.x + int(gl_FragCoord.x);
  int c = cell < P.z ? int(texelFetch(FROM, ivec2(cell % P.w, cell / P.w), 0).r) : 0;
  O = vec4(float((c >> 16) & 255), float((c >> 8) & 255), float(c & 255), 255.0) / 255.0;
}`;

interface Pass {
  program: WebGLProgram;
  shaders: WebGLShader[];
  at: WebGLUniformLocation | null;
}

interface ListTexture {
  texture: WebGLTexture;
  revision: number;
  length: number;
  height: number;
  cells: Float32Array;
  /** Revision that held something other than numbers. */
  bad: number;
}

/** Null where the browser has no WebGL2 with float targets. */
export function openGpu(): GpuDevice | null {
  // Some browsers refuse a context that asks for the faster card.
  const gl = openContext('high-performance') ?? openContext('default');
  return gl?.getExtension('EXT_color_buffer_float') ? new WebGlDevice(gl) : null;
}

function openContext(powerPreference: WebGLPowerPreference): WebGL2RenderingContext | null {
  try {
    const canvas = typeof OffscreenCanvas === 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(1, 1);
    return canvas.getContext('webgl2', {
      antialias: false, depth: false, stencil: false, alpha: false, preserveDrawingBuffer: true, powerPreference,
    }) as WebGL2RenderingContext | null;
  } catch {
    return null;
  }
}

class WebGlDevice implements GpuDevice {
  readonly capacity: number;
  readonly maxWidth: number;
  private readonly gl: WebGL2RenderingContext;
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null;
  private readonly listWidth: number;
  private readonly lists = new Map<object, ListTexture>();
  private readonly passes = new Map<string, Pass>();
  private readonly vertices: WebGLVertexArrayObject;
  private readonly listFrame: WebGLFramebuffer;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.parallel = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
    this.maxWidth = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    // A power of two: every WebGL2 limit is at least 2048.
    this.listWidth = this.maxWidth >= 4096 ? 4096 : 2048;
    this.capacity = this.maxWidth * this.maxWidth;
    this.vertices = gl.createVertexArray();
    this.listFrame = gl.createFramebuffer();
    gl.disable(gl.DITHER);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  refuses(loop: GpuLoop, uniforms: number): string | null {
    const gl = this.gl;
    if (loop.reads.length > (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number)) {
      return `읽는 리스트가 ${loop.reads.length}개라 너무 많습니다`;
    }
    const targets = Math.min(
      gl.getParameter(gl.MAX_DRAW_BUFFERS) as number, gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) as number,
    );
    if (loop.sites.length > targets) {
      return `리스트에 쓰는 블록이 ${loop.sites.length}개라 너무 많습니다`;
    }
    // One vector is kept for `SIZE`.
    if (((uniforms + 3) >> 2) + 1 > (gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) as number)) {
      return '쓰는 변수가 너무 많습니다';
    }
    return null;
  }

  program(loop: GpuLoop): GpuProgram {
    const gl = this.gl;
    const { program, shaders } = this.link(`#version 300 es\nprecision highp float;\nprecision highp int;\n` +
        `#define LIST_WIDTH ${this.listWidth}\n${loop.code}`);
    const frame = gl.createFramebuffer();
    const targets = loop.sites.map(() => gl.createTexture());
    let width = 0;
    let height = 0;
    let answers: Float32Array[] = [];
    let settled: 'pending' | 'ready' | 'failed' = 'pending';
    let uniformAt: WebGLUniformLocation | null = null;
    let sizeAt: WebGLUniformLocation | null = null;

    const resize = (nextWidth: number, nextHeight: number): boolean => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      if (nextWidth === width && nextHeight === height) {
        return true;
      }
      width = nextWidth;
      height = nextHeight;
      gl.activeTexture(gl.TEXTURE0);
      targets.forEach((texture, at) => {
        const wide = !loop.sites[at]!.linear;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, wide ? gl.RG32F : gl.R32F, width, height, 0,
          wide ? gl.RG : gl.RED, gl.FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + at, gl.TEXTURE_2D, texture, 0);
      });
      gl.drawBuffers(targets.map((_, at) => gl.COLOR_ATTACHMENT0 + at));
      answers = loop.sites.map((site) => new Float32Array(width * height * (site.linear ? 1 : 2)));
      return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    };

    /** Reads one target; a browser that only gives four channels has the rest dropped here. */
    const read = (at: number): void => {
      const channels = loop.sites[at]!.linear ? 1 : 2;
      const wanted = channels === 1 ? gl.RED : gl.RG;
      const out = answers[at]!;
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + at);
      if (gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) === wanted &&
        gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === gl.FLOAT) {
        gl.readPixels(0, 0, width, height, wanted, gl.FLOAT, out);
        return;
      }
      const full = new Float32Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, full);
      for (let cell = 0; cell < width * height; cell += 1) {
        for (let channel = 0; channel < channels; channel += 1) {
          out[cell * channels + channel] = full[cell * 4 + channel]!;
        }
      }
    };

    return {
      state: () => {
        if (settled !== 'pending') {
          return settled;
        }
        if (gl.isContextLost()) {
          return (settled = 'failed');
        }
        if (this.parallel && !gl.getProgramParameter(program, this.parallel.COMPLETION_STATUS_KHR)) {
          return 'pending';
        }
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
          console.warn('[tessvm] $GPU', gl.getShaderInfoLog(shaders[1]!) || gl.getProgramInfoLog(program));
          return (settled = 'failed');
        }
        gl.useProgram(program);
        loop.reads.forEach((_, at) => gl.uniform1i(gl.getUniformLocation(program, `L${at}`), at));
        uniformAt = gl.getUniformLocation(program, 'U');
        sizeAt = gl.getUniformLocation(program, 'SIZE');
        return (settled = 'ready');
      },
      run: (uniforms, size, lists, keeps = []) => {
        if (gl.isContextLost()) {
          return null;
        }
        // Showing the canvas can leave an error that is not this call's.
        this.clean();
        const textures: WebGLTexture[] = [];
        for (const list of lists) {
          const texture = this.upload(list);
          if (!texture) {
            return null;
          }
          textures.push(texture);
        }
        const kept: Array<WebGLTexture | null> = loop.sites.map((_, at) => (keeps[at] ? this.upload(keeps[at].list) : null));
        if (keeps.some((keep, at) => keep && !kept[at])) {
          return null;
        }
        if (!resize(size.width, Math.ceil(size.total / size.width))) {
          return null;
        }
        const drawn = this.twice(() => {
          gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
          gl.useProgram(program);
          gl.bindVertexArray(this.vertices);
          textures.forEach((texture, at) => {
            gl.activeTexture(gl.TEXTURE0 + at);
            gl.bindTexture(gl.TEXTURE_2D, texture);
          });
          gl.uniform4fv(uniformAt, uniforms);
          gl.uniform4i(sizeAt, size.width, size.inner, size.total, size.seed);
          gl.viewport(0, 0, width, height);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          loop.sites.forEach((_, at) => {
            if (!kept[at]) read(at);
          });
        });
        // Lists on the card change only once the answers are good.
        const copied = drawn && (!kept.some((texture) => texture) || this.twice(() => {
          kept.forEach((texture, at) => {
            if (texture) this.copy(targets[at]!, size.width, size.total, keeps[at]!);
          });
        }));
        return copied ? answers.map((answer, at) => (kept[at] ? null : answer)) : null;
      },
      dispose: () => {
        targets.forEach((texture) => gl.deleteTexture(texture));
        gl.deleteFramebuffer(frame);
        shaders.forEach((shader) => gl.deleteShader(shader));
        gl.deleteProgram(program);
      },
    };
  }

  private link(fragment: string): { program: WebGLProgram; shaders: WebGLShader[] } {
    const gl = this.gl;
    const program = gl.createProgram();
    const shaders = ([[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const).map(([type, source]) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    return { program, shaders };
  }

  /** Draws one texture through a fixed shader into the bound frame. */
  private pass(source: string, from: WebGLTexture, params: [number, number, number, number]): void {
    const gl = this.gl;
    let pass = this.passes.get(source);
    if (!pass) {
      const { program, shaders } = this.link(source);
      pass = { program, shaders, at: gl.getUniformLocation(program, 'P') };
      this.passes.set(source, pass);
    }
    gl.useProgram(pass.program);
    gl.bindVertexArray(this.vertices);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from);
    gl.uniform4i(pass.at, ...params);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Does the work again when it leaves an error; false when the second go does too. */
  private twice(work: () => void): boolean {
    for (let turn = 0; turn < 2 && !this.gl.isContextLost(); turn += 1) {
      work();
      if (this.clean()) return !this.gl.isContextLost();
    }
    return false;
  }

  /** Clears the error flags; true when there were none. */
  private clean(): boolean {
    const gl = this.gl;
    let none = true;
    // A lost context may answer with an error every time.
    for (let turn = 0; turn < 8 && gl.getError() !== gl.NO_ERROR; turn += 1) none = false;
    return none;
  }

  private bindList(texture: WebGLTexture): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.listFrame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  }

  private copy(from: WebGLTexture, width: number, total: number, keep: Keep): void {
    const held = this.lists.get(keep.list.key)!;
    const top = Math.floor(keep.first / this.listWidth);
    const rows = Math.floor((keep.first + total - 1) / this.listWidth) - top + 1;
    this.bindList(held.texture);
    this.gl.viewport(0, top, this.listWidth, rows);
    this.pass(COPY, from, [keep.first, total, width, this.listWidth]);
    held.revision = keep.tag;
  }

  fetch(key: object, revision: number): Float32Array | null {
    const gl = this.gl;
    const held = this.lists.get(key);
    if (!held || gl.isContextLost()) {
      return null;
    }
    this.clean();
    const read = this.twice(() => {
      this.bindList(held.texture);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      if (gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) === gl.RED &&
        gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === gl.FLOAT) {
        gl.readPixels(0, 0, this.listWidth, held.height, gl.RED, gl.FLOAT, held.cells);
      } else {
        const full = new Float32Array(held.cells.length * 4);
        gl.readPixels(0, 0, this.listWidth, held.height, gl.RGBA, gl.FLOAT, full);
        for (let cell = 0; cell < held.cells.length; cell += 1) held.cells[cell] = full[cell * 4]!;
      }
    });
    if (!read) {
      return null;
    }
    held.revision = revision;
    return held.cells;
  }

  picture(key: object, width: number, height: number): OffscreenCanvas | HTMLCanvasElement | null {
    const gl = this.gl;
    const held = this.lists.get(key);
    if (!held || gl.isContextLost() || width > this.maxWidth || height > this.maxWidth) {
      return null;
    }
    const canvas = gl.canvas;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    // A browser may give less than was asked for.
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) {
      return null;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    this.pass(PICTURE, held.texture, [width, height, held.length, this.listWidth]);
    if (!this.clean()) {
      // The next picture gets a new drawing buffer.
      canvas.width = 1;
      canvas.height = 1;
      return null;
    }
    return canvas;
  }

  /** The list as a texture, sent again only after a write. */
  private upload(list: GpuList): WebGLTexture | null {
    const gl = this.gl;
    let held = this.lists.get(list.key);
    if (held && held.revision === list.revision && held.length === list.length) {
      return held.texture;
    }
    if (held?.bad === list.revision) {
      return null;
    }
    const height = Math.max(1, Math.ceil(list.length / this.listWidth));
    if (height > this.maxWidth) {
      return null;
    }
    if (!held) {
      held = { texture: gl.createTexture()!, revision: NaN, length: -1, height: 0, cells: new Float32Array(0), bad: NaN };
      this.lists.set(list.key, held);
    }
    if (held.cells.length !== height * this.listWidth) {
      held.cells = new Float32Array(height * this.listWidth);
    }
    if (!list.fill(held.cells)) {
      held.bad = list.revision;
      return null;
    }
    const { texture, cells } = held;
    const fresh = held.height !== height;
    const sent = this.twice(() => {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (fresh) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, this.listWidth, height, 0, gl.RED, gl.FLOAT, cells);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.listWidth, height, gl.RED, gl.FLOAT, cells);
      }
    });
    if (!sent) {
      held.revision = NaN;
      held.height = 0;
      return null;
    }
    held.height = height;
    held.revision = list.revision;
    held.length = list.length;
    return held.texture;
  }

  dispose(): void {
    this.lists.forEach((held) => this.gl.deleteTexture(held.texture));
    this.lists.clear();
    this.passes.forEach(({ program, shaders }) => {
      shaders.forEach((shader) => this.gl.deleteShader(shader));
      this.gl.deleteProgram(program);
    });
    this.passes.clear();
    this.gl.deleteVertexArray(this.vertices);
    this.gl.deleteFramebuffer(this.listFrame);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
