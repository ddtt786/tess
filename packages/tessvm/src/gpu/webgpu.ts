/** @fileoverview WebGPU programs that compute one invocation per loop round, writing into the lists themselves. */
import type { GpuList } from './device.ts';
import { directLists, type GpuLoop } from './plan.ts';

export interface DirectProgram {
  state(): 'pending' | 'ready' | 'failed';
  /** `tags` holds the revision each written list has from then on, 0 for a list only read. */
  run(uniforms: Float32Array<ArrayBuffer>, ints: Int32Array<ArrayBuffer>, lists: GpuList[], tags: number[]): boolean;
  dispose(): void;
}

export interface DirectDevice {
  readonly capacity: number;
  readonly maxWidth: number;
  refuses(loop: GpuLoop, uniforms: number): string | null;
  program(loop: GpuLoop): DirectProgram;
  /** The items the card holds for a list, which then count as `revision`. */
  fetch(key: object, revision: number): Float32Array | null;
  /** Draws the first `width * height` items of a list as colours. */
  picture(key: object, width: number, height: number): ImageBitmap | null;
  dispose(): void;
}

const QUAD = `
@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(select(-1.0, 3.0, i == 1u), select(-1.0, 3.0, i == 2u), 0.0, 1.0);
}
struct Size { width: u32, height: u32, items: u32, first: u32 }
@group(0) @binding(0) var<uniform> P: Size;`;

/** Two pixels per item: the low three bytes, then the high one. */
const BYTES = `${QUAD}
@group(0) @binding(1) var<storage, read> L: array<u32>;
@fragment fn f(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let x = u32(at.x);
  let k = P.first + u32(at.y) * (P.width / 2u) + x / 2u;
  if (k >= P.items) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let c = L[k];
  if (x % 2u == 1u) { return vec4f(f32(c >> 24u) / 255.0, 0.0, 0.0, 1.0); }
  return vec4f(f32(c & 255u), f32((c >> 8u) & 255u), f32((c >> 16u) & 255u), 255.0) / 255.0;
}`;

/** `red * 65536 + green * 256 + blue`, top row first. */
const PICTURE = `${QUAD}
@group(0) @binding(1) var<storage, read> L: array<f32>;
@fragment fn f(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let k = u32(at.y) * P.width + u32(at.x);
  if (k >= P.items) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let c = i32(L[k]);
  return vec4f(f32((c >> 16u) & 255), f32((c >> 8u) & 255), f32(c & 255), 255.0) / 255.0;
}`;

const READ_WIDTH = 4096;
const READ_ROWS = 4096;

interface ListBuffer {
  buffer: GPUBuffer;
  revision: number;
  length: number;
  cells: Float32Array<ArrayBuffer>;
  bad: number;
}

/**
 * Null where there is no WebGPU, or where what it draws cannot be read back at
 * once: some browsers alter canvas pixels, and two cards may not share them.
 */
export async function openWebGpu(): Promise<DirectDevice | null> {
  const gpu = typeof navigator === 'undefined' ? undefined : navigator.gpu;
  if (!gpu || typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  for (const powerPreference of ['high-performance', 'low-power'] as const) {
    try {
      const adapter = await gpu.requestAdapter({ powerPreference });
      if (!adapter) {
        continue;
      }
      const { maxStorageBuffersPerShaderStage, maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
      const device = await adapter.requestDevice({
        requiredLimits: { maxStorageBuffersPerShaderStage, maxStorageBufferBindingSize, maxBufferSize },
      });
      const opened = new WebGpuDevice(device);
      if (opened.works()) {
        return opened;
      }
      opened.dispose();
    } catch {
      // The next adapter is tried.
    }
  }
  return null;
}

class WebGpuDevice implements DirectDevice {
  readonly capacity = 2 ** 27;
  readonly maxWidth: number;
  private readonly device: GPUDevice;
  private readonly lists = new Map<object, ListBuffer>();
  private readonly passes = new Map<string, GPURenderPipeline>();
  private readonly size: GPUBuffer;
  private lost = false;
  /** Passed `works`; errors before that only rule the adapter out. */
  private trusted = false;
  private readonly drawn = new OffscreenCanvas(1, 1);
  private readonly drawing: GPUCanvasContext;
  private readonly read = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;

  constructor(device: GPUDevice) {
    this.device = device;
    this.maxWidth = device.limits.maxComputeWorkgroupsPerDimension * 8;
    this.size = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.drawing = this.drawn.getContext('webgpu') as GPUCanvasContext;
    this.configure();
    void device.lost.then(() => {
      this.lost = true;
    });
    device.addEventListener('uncapturederror', (event) => {
      event.preventDefault();
      if (this.trusted && !this.lost) console.warn('[tessvm] $GPU', event.error.message);
      this.lost = true;
    });
  }

  private configure(): void {
    this.drawing.configure({ device: this.device, format: 'rgba8unorm', alphaMode: 'opaque' });
  }

  /** Sends items through both ways out and compares them. */
  works(): boolean {
    const items = Float32Array.from({ length: 300 }, (_, at) => (at * 7919 + 13) * 131 % 0xffffff);
    items[1] = -0.1;
    items[2] = 3.4e38;
    const key = {};
    this.upload({
      key, revision: 1, length: items.length,
      fill(out) {
        out.set(items);
        return true;
      },
    });
    const back = this.fetch(key, 1);
    const picture = this.picture(key, 20, 15);
    let same = Boolean(back && picture) && items.every((item, at) => item === back![at]);
    if (same) {
      this.read.canvas.width = 20;
      this.read.canvas.height = 15;
      this.read.drawImage(picture!, 0, 0);
      const { data } = this.read.getImageData(0, 0, 20, 15);
      same = items.every((item, at) => at === 1 || at === 2 ||
        item === data[at * 4]! * 65536 + data[at * 4 + 1]! * 256 + data[at * 4 + 2]!);
    }
    picture?.close();
    this.lists.get(key)?.buffer.destroy();
    this.lists.delete(key);
    this.trusted = same;
    return same;
  }

  refuses(loop: GpuLoop): string | null {
    const count = directLists(loop).length;
    return count > this.device.limits.maxStorageBuffersPerShaderStage ? `쓰는 리스트가 ${count}개라 너무 많습니다` : null;
  }

  program(loop: GpuLoop): DirectProgram {
    const { device } = this;
    const lists = directLists(loop);
    const module = device.createShaderModule({ code: loop.code });
    const layout = device.createBindGroupLayout({
      entries: [
        ...[0, 1].map((binding) => ({
          binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' as const },
        })),
        ...lists.map((list, at) => ({
          binding: at + 2,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: loop.writes.includes(list) ? 'storage' as const : 'read-only-storage' as const },
        })),
      ],
    });
    let pipeline: GPUComputePipeline | null = null;
    let failed = false;
    device.createComputePipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'main' },
    }).then((made) => {
      pipeline = made;
    }, async (error: Error) => {
      failed = true;
      const info = await module.getCompilationInfo().catch(() => null);
      console.warn('[tessvm] $GPU', info?.messages.find((message) => message.type === 'error')?.message ?? error.message);
    });
    const uniforms: GPUBuffer[] = [];
    const send = (at: number, data: Float32Array<ArrayBuffer> | Int32Array<ArrayBuffer>): GPUBuffer => {
      uniforms[at] ??= device.createBuffer({
        size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(uniforms[at], 0, data);
      return uniforms[at];
    };
    return {
      state: () => (failed || this.lost ? 'failed' : pipeline ? 'ready' : 'pending'),
      run: (floats, ints, given, tags) => {
        if (!pipeline || this.lost) {
          return false;
        }
        const held: ListBuffer[] = [];
        for (const list of given) {
          const buffer = this.upload(list);
          if (!buffer) {
            return false;
          }
          held.push(buffer);
        }
        const buffers = [send(0, floats), send(1, ints), ...held.map((list) => list.buffer)];
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, device.createBindGroup({
          layout, entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
        }));
        pass.dispatchWorkgroups(Math.ceil(ints[0]! / 8), Math.ceil(Math.ceil(ints[2]! / ints[0]!) / 8));
        pass.end();
        device.queue.submit([encoder.finish()]);
        held.forEach((list, at) => {
          if (tags[at]) list.revision = tags[at];
        });
        return true;
      },
      dispose: () => uniforms.forEach((buffer) => buffer.destroy()),
    };
  }

  fetch(key: object, revision: number): Float32Array | null {
    const held = this.lists.get(key);
    if (!held || this.lost) {
      return null;
    }
    const { canvas } = this.read;
    const across = READ_WIDTH / 2;
    const bits = new Uint32Array(held.cells.buffer);
    for (let first = 0; first < held.length; first += across * READ_ROWS) {
      const rows = Math.min(READ_ROWS, Math.ceil((held.length - first) / across));
      this.draw(BYTES, held, READ_WIDTH, rows, first);
      if (canvas.width !== READ_WIDTH || canvas.height !== rows) {
        canvas.width = READ_WIDTH;
        canvas.height = rows;
      }
      this.read.drawImage(this.drawn, 0, 0);
      const pixels = new Uint32Array(this.read.getImageData(0, 0, READ_WIDTH, rows).data.buffer);
      const end = Math.min(held.length, first + across * rows);
      for (let at = first, pixel = 0; at < end; at += 1, pixel += 2) {
        bits[at] = (pixels[pixel]! & 0xffffff) | (pixels[pixel + 1]! << 24);
      }
    }
    held.revision = revision;
    return held.cells;
  }

  picture(key: object, width: number, height: number): ImageBitmap | null {
    const held = this.lists.get(key);
    const limit = this.device.limits.maxTextureDimension2D;
    if (!held || this.lost || width > limit || height > limit) {
      return null;
    }
    this.draw(PICTURE, held, width, height, 0);
    return this.drawn.transferToImageBitmap();
  }

  private draw(code: string, list: ListBuffer, width: number, height: number, first: number): void {
    const { device } = this;
    let pipeline = this.passes.get(code);
    if (!pipeline) {
      const module = device.createShaderModule({ code });
      pipeline = device.createRenderPipeline({
        layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] },
      });
      this.passes.set(code, pipeline);
    }
    if (this.drawn.width !== width || this.drawn.height !== height) {
      this.drawn.width = width;
      this.drawn.height = height;
      // Some browsers drop the configuration with the size.
      this.configure();
    }
    device.queue.writeBuffer(this.size, 0, new Uint32Array([width, height, list.length, first]));
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.drawing.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.size } }, { binding: 1, resource: { buffer: list.buffer } }],
    }));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /** The list as a buffer, sent again only after a write. */
  private upload(list: GpuList): ListBuffer | null {
    const { device } = this;
    let held = this.lists.get(list.key);
    if (held && held.revision === list.revision && held.length === list.length) {
      return held;
    }
    const bytes = Math.max(1, list.length) * 4;
    if (held?.bad === list.revision || bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
      return null;
    }
    if (!held || held.buffer.size !== bytes) {
      held?.buffer.destroy();
      held = {
        buffer: device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }),
        revision: NaN, length: -1, cells: new Float32Array(Math.max(1, list.length)), bad: NaN,
      };
      this.lists.set(list.key, held);
    }
    if (!list.fill(held.cells)) {
      held.bad = list.revision;
      held.revision = NaN;
      return null;
    }
    device.queue.writeBuffer(held.buffer, 0, held.cells);
    held.revision = list.revision;
    held.length = list.length;
    return held;
  }

  dispose(): void {
    this.lost = true;
    this.lists.clear();
    this.device.destroy();
  }
}
