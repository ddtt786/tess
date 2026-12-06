/**
 * Costume and sound assets: Entry stores them at `temp/<2>/<2>/image|sound/<name>.<ext>`,
 * pointed to by `fileurl` in `project.json`.
 */
import { includesText, u16be, u16le, u32be } from './bytes.ts';
import { EMPTY_HOST, basename, extname } from './host.ts';
import { seedFrom } from './ids.ts';
import { audioDuration } from './audio.ts';
import type { Node } from '@tess/parser';
import type { Context } from './context.ts';
import type { EntryAsset } from './types.ts';

/**
 * Width and height of an image.
 *
 * @example
 * ```typescript
 * const size: Size = { width: 100, height: 100 };
 * ```
 */
interface Size {
  width: number;
  height: number;
}

/**
 * File info from a `costume` or `sound` declaration.
 *
 * @example
 * ```typescript
 * const decl: AssetDecl = { id: 'abc', file: 'image.png', width: 100, height: 100 };
 * ```
 */
interface AssetDecl {
  id: string;
  file: string;
  name?: string | null;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

const IMAGE_TYPES: Record<string, string> = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.gif': 'gif', '.svg': 'svg', '.bmp': 'bmp' };
const SOUND_TYPES = new Set(['.mp3', '.wav', '.ogg', '.m4a']);

/** Media types a `data:` address may carry, as the extension a file of that kind has. */
const DATA_TYPES: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/gif': '.gif',
  'image/svg+xml': '.svg', 'image/bmp': '.bmp',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav',
  'audio/wave': '.wav', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a',
};

/**
 * The extension that says what an asset is. A `data:` address (an editor keeping
 * files in memory) says it with its media type instead of a file name.
 */
function assetExt(file: string): string {
  const data = /^data:([^;,]+)/i.exec(file);
  if (data) return DATA_TYPES[data[1]!.toLowerCase()] ?? '';
  return extname(file).toLowerCase();
}

/**
 * Deterministic 32-character Entry asset filename from a key.
 *
 * @param key key the name derives from
 * @returns 32-character alphanumeric name
 * @example
 * ```typescript
 * const filename = assetFilename('image:my_image.png:1024');
 * ```
 */
export function assetFilename(key: string): string {
  let state = seedFrom(key) || 1;
  let name = '';
  for (let i = 0; i < 32; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    name += ALPHABET[state % ALPHABET.length];
  }
  return name;
}

/**
 * Entry `fileurl` for an asset.
 *
 * @param kind 'image' or 'sound'
 * @param filename 32-character asset filename
 * @param ext extension (e.g. '.png', '.mp3')
 * @returns file path in Entry's layout
 * @example
 * ```typescript
 * const url = fileUrlFor('image', 'abcdefghijklmnopqrstuvwxyz012345', '.png');
 * // 'temp/ab/cd/image/abcdefghijklmnopqrstuvwxyz012345.png'
 * ```
 */
export function fileUrlFor(kind: string, filename: string, ext: string): string {
  return `temp/${filename.slice(0, 2)}/${filename.slice(2, 4)}/${kind}/${filename}${ext}`;
}

/**
 * Image size from PNG, JPEG, GIF or SVG bytes.
 *
 * @param buffer image bytes
 * @returns size, or `null` when unreadable
 * @example
 * ```typescript
 * const buffer = new Uint8Array(await file.arrayBuffer());
 * const size = imageSize(buffer);
 * if (size) console.log(size.width, size.height);
 * ```
 */
export function imageSize(buffer: Uint8Array): Size | null {
  if (buffer.length >= 24 && u32be(buffer, 0) === 0x89504e47) {
    return { width: u32be(buffer, 16), height: u32be(buffer, 20) };
  }
  if (buffer.length >= 10 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
    return { width: u16le(buffer, 6), height: u16le(buffer, 8) };
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue; }
      const marker = buffer[offset + 1];
      const length = u16be(buffer, offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: u16be(buffer, offset + 5), width: u16be(buffer, offset + 7) };
      }
      offset += 2 + length;
    }
  }
  if (includesText(buffer, '<svg')) return svgSize(buffer);
  return null;
}

/**
 * SVG size from `width`/`height`, else from `viewBox`.
 *
 * @param buffer SVG bytes
 * @returns size, or `null` when unreadable
 * @example
 * ```typescript
 * const buffer = new TextEncoder().encode('<svg width="100" height="200"></svg>');
 * const size = svgSize(buffer); // { width: 100, height: 200 }
 * ```
 */
function svgSize(buffer: Uint8Array): Size | null {
  const text = new TextDecoder('utf-8').decode(buffer);
  const tag = text.match(/<svg\b[^>]*>/i)?.[0];
  if (!tag) return null;

  const length = (attr: string): number | null => {
    const raw = tag.match(new RegExp(`\\b${attr}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1]?.trim();
    if (!raw) return null;
    const match = raw.match(/^([\d.]+)(px)?$/i); // % and other units give no pixel size, so they are ignored
    const value = match ? Number(match[1]) : null;
    return value !== null && Number.isFinite(value) && value > 0 ? value : null;
  };

  const width = length('width');
  const height = length('height');
  if (width && height) return { width, height };

  const viewBox = tag.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1];
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2]! > 0 && parts[3]! > 0) {
      return { width: parts[2]!, height: parts[3]! };
    }
  }
  return null;
}

/**
 * Builds an Entry asset from a declared file, measuring size or duration from the file;
 * explicit `size` / `for` win. Warns only when the file is missing and nothing was declared.
 *
 * @param kind 'image' or 'sound'
 * @param decl declaration
 * @param ctx compiler context
 * @param node source AST node (for warning locations)
 * @returns Entry asset
 * @example
 * ```typescript
 * const asset = makeAsset('image', { id: 'img1', file: 'cat.png' }, ctx, node);
 * ```
 */
export function makeAsset(
  kind: 'image' | 'sound',
  { id, file, name, width, height, duration }: AssetDecl,
  ctx: Context,
  node: Node,
): EntryAsset {
  const ext = assetExt(file);
  const isImage = kind === 'image';

  if (isImage && !IMAGE_TYPES[ext]) ctx.warn(node, `'${file}' 은(는) 엔트리가 아는 이미지 형식이 아닙니다.`);
  if (!isImage && !SOUND_TYPES.has(ext)) ctx.warn(node, `'${file}' 은(는) 엔트리가 아는 소리 형식이 아닙니다.`);

  // `assetUrls` means the path already is the address the work loads from, so
  // nothing is looked up and nothing is packed.
  if (ctx.options.assetUrls) return urlAsset(kind, { id, file, name, width, height, duration }, ext);

  const resolved = findAsset(file, ctx);
  const declared = isImage ? Boolean(width && height) : duration !== null && duration !== undefined;
  let size = width && height ? { width, height } : null;
  let seconds = duration ?? null;
  let bytes = null;

  if (resolved) {
    bytes = host(ctx).readFile(resolved);
    if (bytes) {
      if (isImage && !size) size = imageSize(bytes);
      if (!isImage && seconds === null) seconds = audioDuration(bytes, ext);
    }
  } else if (!declared) {
    const hint = isImage ? `size ${'가로'} ${'세로'}` : 'for 초';
    ctx.warn(node, `리소스 파일 '${file}' 을(를) 찾지 못했습니다. 경로만 기록합니다. (${hint} 를 적어 두면 이 알림이 사라집니다)`);
  }
  if (isImage && !size) size = { width: 100, height: 100 };

  const filename = assetFilename(`${kind}:${file}:${bytes ? bytes.length : 0}`);
  const asset: EntryAsset = {
    id,
    name: name ?? basename(file),
    filename,
    fileurl: fileUrlFor(kind, filename, ext),
    ext,
  };

  if (isImage) {
    asset.imageType = IMAGE_TYPES[ext] ?? 'png';
    asset.dimension = { width: size!.width, height: size!.height };
    delete asset.ext;
  } else {
    asset.duration = seconds ?? 1;
  }

  if (resolved) ctx.assetFiles.push({ source: resolved, target: asset.fileurl });

  // A raster copy beside a vector costume is included too; Entry keeps both and the runner uses the copy.
  if (isImage && resolved && ext === '.svg') {
    const twin = resolved.replace(/\.svg$/i, '.png');
    if (host(ctx).isFile(twin)) {
      const target = fileUrlFor(kind, filename, '.png');
      asset.pngurl = target;
      ctx.assetFiles.push({ source: twin, target });
    }
  }
  return asset;
}

/**
 * Finds a file beside the source or in the configured asset folders.
 *
 * @param file relative path
 * @param ctx compiler context
 * @returns absolute path, or `null`
 * @example
 * ```typescript
 * const path = findAsset('image.png', ctx);
 * ```
 */
function findAsset(file: string, ctx: Context): string | null {
  const files = host(ctx);
  for (const dir of ctx.options.assetDirs ?? []) {
    const candidate = files.resolve(dir, file);
    if (files.isFile(candidate)) return candidate;
  }
  return null;
}

/** Where the compiler reads files from; nowhere unless the caller says. */
function host(ctx: Context) {
  return ctx.options.host ?? EMPTY_HOST;
}

/**
 * The asset for a costume or sound that already has an address. Its size and
 * length come from the source, since there is no file here to measure.
 */
function urlAsset(
  kind: 'image' | 'sound',
  { id, file, name, width, height, duration }: AssetDecl,
  ext: string,
): EntryAsset {
  const asset: EntryAsset = {
    id,
    name: name ?? basename(file),
    filename: assetFilename(`${kind}:${file}:0`),
    fileurl: file,
    ext,
  };
  if (kind === 'image') {
    asset.imageType = IMAGE_TYPES[ext] ?? 'png';
    asset.dimension = { width: width || 100, height: height || 100 };
    delete asset.ext;
    // Entry keeps a vector costume twice and names the raster the same way, so
    // the runner has both and picks the one worth drawing.
    if (ext === '.svg') asset.pngurl = `${file.slice(0, -4)}.png`;
  } else {
    asset.duration = duration ?? 1;
  }
  return asset;
}
