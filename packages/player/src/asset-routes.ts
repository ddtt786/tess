/**
 * Decides where `run` serves assets: both the hashed `temp/...` path and a readable `/assets/...`
 * path, with `project.json` urls rewritten to the readable one. Conflicting or external paths keep their url.
 */
import path from 'node:path';
import type { AssetFile, EntryProject } from '@tess/compiler';

/**
 * Serving paths of assets and the urls `project.json` should use.
 *
 * @example
 * ```typescript
 * const routes: AssetRoutes = {
 *   files: new Map([['/assets/image.png', '/path/to/image.png']]),
 *   rewrites: new Map([['temp/12/34/image/1234.png', '/assets/image.png']])
 * };
 * ```
 */
export interface AssetRoutes {
  /**
   * Served url -> file on disk.
   *
   * @example
   * ```typescript
   * files.get('/assets/image.png'); // '/path/to/image.png'
   * ```
   */
  files: Map<string, string>;
  /**
   * Entry file url -> url it should point to.
   *
   * @example
   * ```typescript
   * rewrites.get('temp/12/34/image/1234.png'); // '/assets/image.png'
   * ```
   */
  rewrites: Map<string, string>;
}

/**
 * Urls the server uses itself, unavailable for assets.
 *
 * @example
 * ```typescript
 * if (RESERVED.has('/index.html')) { return; }
 * ```
 */
const RESERVED = new Set([
  '/', '/index.html', '/project.json', '/sourcemap.json', '/debug-ui.js',
  '/__reload', '/__log',
]);

/**
 * Path prefixes the server uses itself.
 *
 * @example
 * ```typescript
 * if (RESERVED_PREFIXES.some(prefix => url.startsWith(prefix))) { return; }
 * ```
 */
const RESERVED_PREFIXES = ['/lib/', '/arrow/', '/temp/', '/api/'];

/**
 * Path relative to an asset folder, or `null` outside them.
 *
 * @param source file path
 * @param assetDirs asset folders
 * @returns relative path or `null`
 *
 * @example
 * ```typescript
 * const url = publicPath('/dir/file.png', ['/dir']); // '/file.png'
 * ```
 */
function publicPath(source: string, assetDirs: string[]): string | null {
  for (const dir of assetDirs) {
    const relative = path.relative(dir, source);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    return `/${relative.split(path.sep).join('/')}`;
  }
  return null;
}

/**
 * Whether a url is reserved or taken.
 *
 * @param url url to check
 * @param taken urls in use
 * @returns `true` when reserved or taken
 *
 * @example
 * ```typescript
 * const isTaken = isReserved('/project.json', new Set()); // true
 * ```
 */
const isReserved = (url: string, taken: Set<string>) => RESERVED.has(url)
  || taken.has(url)
  || RESERVED_PREFIXES.some((prefix) => url.startsWith(prefix));

/**
 * Builds serving paths and rewrite rules for assets.
 *
 * @param assets asset files
 * @param assetDirs folders searched
 * @param taken urls the server already uses
 * @returns routes
 *
 * @example
 * ```typescript
 * const routes = assetRoutes(assets, ['/assets'], ['/custom.ent']);
 * ```
 */
export function assetRoutes(
  assets: AssetFile[],
  assetDirs: string[] = [],
  taken: string[] = [],
): AssetRoutes {
  const reserved = new Set(taken);
  const files = new Map<string, string>();
  for (const { source, target } of assets) files.set(`/${target}`, source);

  // If two folders claim the same name, neither gets the url.
  const claims = new Map<string, Set<string>>();
  for (const { source } of assets) {
    const url = publicPath(source, assetDirs);
    if (!url || isReserved(url, reserved)) continue;
    if (!claims.has(url)) claims.set(url, new Set());
    claims.get(url)!.add(source);
  }

  const rewrites = new Map<string, string>();
  for (const { source, target } of assets) {
    const url = publicPath(source, assetDirs);
    if (!url || claims.get(url)?.size !== 1) continue;
    files.set(url, source);
    rewrites.set(target, url);
  }
  return { files, rewrites };
}

/**
 * Copy of the work with file urls rewritten to served ones; the original is untouched.
 *
 * @param project original work
 * @param rewrites rewrite rules
 * @returns rewritten copy
 *
 * @example
 * ```typescript
 * const newProject = withServedAssets(project, rewrites);
 * ```
 */
export function withServedAssets(project: EntryProject, rewrites: Map<string, string>): EntryProject {
  if (rewrites.size === 0) return project;
  return rewriteUrls(project, rewrites) as EntryProject;
}

/** Keys that point at files; `pngurl` is the raster copy of a vector costume. */
const URL_KEYS = new Set(['fileurl', 'pngurl']);

/**
 * Rewrites every file url in a value by the rules.
 *
 * @param value object or array
 * @param rewrites rewrite rules
 * @returns rewritten copy
 *
 * @example
 * ```typescript
 * const rewritten = rewriteUrls({ fileurl: 'old.png' }, new Map([['old.png', 'new.png']]));
 * ```
 */
function rewriteUrls(value: unknown, rewrites: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => rewriteUrls(item, rewrites));
  if (!value || typeof value !== 'object') return value;

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = URL_KEYS.has(key) && typeof item === 'string' && rewrites.has(item)
      ? rewrites.get(item)
      : rewriteUrls(item, rewrites);
  }
  return out;
}
