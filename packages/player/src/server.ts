/**
 * Light static server for `tess run`:
 * - `/`: run page
 * - `/project.json`: compiled work (asset links use served urls)
 * - `/assets/...`: costume and sound files as on disk
 * - `/temp/...`: the same files at the paths the Entry runner expects
 * - `/<name>.ent`: download bundle, built on first request
 * - `/lib/...`: locally installed `@entrylabs/entry`, if any
 * - `/debug-ui.js`: debug panel UI module
 * - `/api/expansionBlock/tts/read.mp3`: TTS proxy to playentry.org
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { playerPage, DEBUG_UI_PATH, PREACT_PATH } from './template.ts';
import { assetRoutes, withServedAssets } from './asset-routes.ts';
import { makeEntryBundle } from '@tess/compiler';
import type { AssetFile, EntryProject, SourceMap } from '@tess/compiler';

/**
 * Options for `serveProject`.
 *
 * @example
 * ```typescript
 * const options: ServeOptions = {
 *   project: entryProject,
 *   name: 'My Project',
 *   port: 2013
 * };
 * ```
 */
export interface ServeOptions {
  project: EntryProject;
  assets?: AssetFile[];
  assetDirs?: string[];
  name: string;
  port?: number;
  cwd?: string;
  reload?: boolean;
  sourceMap?: SourceMap;
  boost?: boolean;
}

/**
 * Handle of the running server for the CLI.
 *
 * @example
 * ```typescript
 * const server = await serveProject(options);
 * console.log(`serving at ${server.url}`);
 * await server.close();
 * ```
 */
export interface RunningServer {
  url: string;
  runtime: string;
  close(): Promise<void>;
  update(next: {
    project: EntryProject;
    assets?: AssetFile[];
    sourceMap?: SourceMap;
  }): void;
}

// entryjs TTS (block_ai_utilize_tts.js) requests `${Entry.baseUrl}/api/expansionBlock/tts/read.mp3?...`
// from the browser; baseUrl is this server, and playentry.org sends no CORS headers, so the request is
// forwarded server-side and the mp3 returned same-origin.
const TTS_PROXY_PATH = '/api/expansionBlock/tts/read.mp3';

/** Every control character but tab and line feed. */
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Text for the terminal, without control characters. */
function plainText(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return text.replace(CONTROL_CHARS, ' ');
}

/** Whether the Host header names this machine; other names reached it through DNS rebinding. */
function isLoopbackHost(host: string | undefined): boolean {
  const name = (host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

/** Whether a request carries no origin, or this server's own. */
function isOwnOrigin(request: http.IncomingMessage): boolean {
  const origin = request.headers.origin;
  return origin === undefined || origin === `http://${request.headers.host}`;
}

/** Whether `target` lies in `dir` itself, not in a sibling that shares its prefix. */
function isInside(dir: string, target: string): boolean {
  const relative = path.relative(dir, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.bmp': 'image/bmp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.ent': 'application/octet-stream',
};

// jsDelivr refuses every file of npm packages over 150MB (403); @entrylabs/entry exceeds it,
// so it comes from unpkg, which has no such limit.
const CDN = 'https://unpkg.com/@entrylabs/entry@4.0.22';

const DEBUG_UI_FILE = fileURLToPath(new URL('./debug-ui.ts', import.meta.url));

/**
 * Debug panel source for the browser; the tessvm server serves the same file at the same url.
 *
 * The debug panel is authored in TypeScript but served to a browser, so the
 * annotations are erased on the way out. Stripping replaces types with spaces,
 * keeping every line and column aligned with the source.
 */
export function debugUiSource() {
  return stripTypeScriptTypes(fs.readFileSync(DEBUG_UI_FILE, 'utf-8'), { mode: 'strip' });
}

/**
 * Default port of `run`.
 *
 * @example
 * ```typescript
 * const port = options.port ?? DEFAULT_PORT;
 * ```
 */
export const DEFAULT_PORT = 2013;

// preact needs only dist/preact.mjs, an ESM with no imports.
/**
 * `dist` folder of the preact the debug panel uses, or `null`.
 *
 * @returns absolute path or `null`
 *
 * @example
 * ```typescript
 * const preactDir = findPreactDir();
 * ```
 */
export function findPreactDir() {
  try {
    return path.dirname(fileURLToPath(import.meta.resolve('preact')));
  } catch {
    return null;
  }
}

/**
 * Folder of an installed entryjs, or `null`.
 *
 * @param from start path (default: cwd)
 * @returns absolute `@entrylabs/entry` path or `null`
 *
 * @example
 * ```typescript
 * const runtimeDir = findLocalRuntime('/path/to/project');
 * ```
 */
export function findLocalRuntime(from = process.cwd()) {
  let dir = path.resolve(from);
  for (;;) {
    const candidate = path.join(dir, 'node_modules', '@entrylabs', 'entry');
    if (fs.existsSync(path.join(candidate, 'dist', 'entry.min.js'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Starts a server running the work in the browser. Assets are served from disk as is;
 * the `.ent` is built only when requested.
 *
 * @param options server options
 * @returns running server handle
 *
 * @example
 * ```typescript
 * const server = await serveProject({ project, name: '테스트 작품' });
 * server.update({ project: newProject });
 * ```
 */
export function serveProject({
  project, assets = [], assetDirs = [], name, port = DEFAULT_PORT, cwd = process.cwd(),
  reload = true, sourceMap = {}, boost = false,
}: ServeOptions): Promise<RunningServer> {
  const localRuntime = findLocalRuntime(cwd);
  const preactDir = findPreactDir();
  const base = localRuntime ? '/lib' : CDN;
  // Source of Entry's default images. Boost (WebGL) cannot upload cross-origin images (entryjs makes
  // Images without crossOrigin), so they always go through this server, proxied from the CDN when missing.
  const mediaBase = localRuntime || boost ? '/lib' : CDN;
  const entName = `${safeName(name)}.ent`;

  let currentProject = project;
  let currentAssets = assets;
  let currentSourceMap = sourceMap;
  // url -> file, for both Entry's temp/... urls and on-disk paths.
  let assetFiles = new Map<string, string>();
  // Copy with fileurl rewritten to served urls; the downloaded .ent uses the original.
  let servedProject = project;
  // The .ent is built only when requested.
  let cachedBundle: Promise<Buffer> | null = null;
  const reloadClients = new Set<http.ServerResponse>();

  const useAssets = (nextProject: EntryProject, nextAssets: AssetFile[]) => {
    const { files, rewrites } = assetRoutes(nextAssets, assetDirs, [`/${entName}`]);
    assetFiles = files;
    servedProject = withServedAssets(nextProject, rewrites);
    cachedBundle = null;
  };
  useAssets(project, assets);

  const renderPage = () => {
    const summary = {
      scenes: currentProject.scenes.length,
      objects: currentProject.objects.length,
      blocks: currentProject.objects.reduce((sum: number, object) => sum + countBlocks(JSON.parse(object.script)), 0),
    };
    return playerPage({ name, base, mediaBase, summary, entName, reload, boost });
  };

  const server = http.createServer((request, response) => {
    let url: string;
    try {
      url = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
    } catch {
      return send(response, 400, '.txt', 'bad request');
    }
    if (!isLoopbackHost(request.headers.host)) return send(response, 403, '.txt', 'forbidden');

    if (reload && url === '/__reload') {
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      response.write(':ok\n\n');
      reloadClients.add(response);
      request.on('close', () => reloadClients.delete(response));
      return;
    }

    if (request.method === 'POST' && url === '/__log') {
      if (!isOwnOrigin(request)) return send(response, 403, '.txt', 'forbidden');
      return receiveLog(request, response);
    }
    if (url === TTS_PROXY_PATH) return proxyTts(request, response);

    if (url === '/' || url === '/index.html') return send(response, 200, '.html', renderPage());
    if (url === '/project.json') return send(response, 200, '.json', JSON.stringify(servedProject));
    if (url === '/sourcemap.json') return send(response, 200, '.json', JSON.stringify(currentSourceMap));
    if (url === `/${entName}`) {
      // First bundling happens here, only when download is pressed.
      cachedBundle ??= makeEntryBundle(currentProject, currentAssets);
      return cachedBundle.then(
        (bytes: Buffer) => send(response, 200, '.ent', bytes),
        (error: Error) => send(response, 500, '.txt', `작품을 묶지 못했습니다: ${plainText(error.message)}`),
      );
    }

    if (assetFiles.has(url)) return sendFile(response, assetFiles.get(url)!);

    if (localRuntime && url.startsWith('/lib/')) {
      const target = path.join(localRuntime, url.slice('/lib/'.length));
      if (isInside(localRuntime, target) && fs.existsSync(target)) return sendFile(response, target);
    }
    if (!localRuntime && boost && url.startsWith('/lib/')) return proxyRuntimeFile(url, response);

    if (url === DEBUG_UI_PATH) return send(response, 200, '.js', debugUiSource());

    // preact imported by the debug panel UI
    if (preactDir && url.startsWith(PREACT_PATH)) {
      const target = path.join(preactDir, url.slice(PREACT_PATH.length));
      if (isInside(preactDir, target) && fs.existsSync(target)) return sendFile(response, target);
    }

    return send(response, 404, '.html', '<h1>404</h1>');
  });

  return new Promise<RunningServer>((resolve, reject) => {
    // The default port is a fixed one so the debugger keeps the same origin
    // between runs (devtools state, bookmarks). Fall back to any free port when
    // it is taken rather than refusing to start.
    let retried = port === DEFAULT_PORT;
    server.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' && retried) {
        retried = false;
        console.error(`포트 ${port} 가 이미 쓰이고 있어 비어 있는 포트로 대신 엽니다.`);
        server.listen(0, '127.0.0.1');
        return;
      }
      reject(error);
    });
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${actual}/`,
        runtime: localRuntime ? '설치된 @entrylabs/entry' : `CDN ${CDN.replace(/^https:\/\//, '')}`,
        // The /__reload SSE stays open while a browser is open, so server.close() alone never calls back and
        // Ctrl+C hangs; end SSE responses first and force-close remaining connections.
        close: () => {
          for (const client of reloadClients) client.end();
          reloadClients.clear();
          server.closeAllConnections?.();
          return new Promise<void>((done) => { server.close(() => done()); });
        },
        /** Swaps in a recompiled work and reloads open browsers. */
        update({ project: nextProject, assets: nextAssets = [], sourceMap: nextSourceMap = {} }) {
          currentProject = nextProject;
          currentAssets = nextAssets;
          currentSourceMap = nextSourceMap;
          useAssets(nextProject, nextAssets);
          for (const client of reloadClients) client.write('event: reload\ndata: ok\n\n');
        },
      });
    });
  });
}

/** Prints panics from the browser to the terminal that started this server. */
function receiveLog(request: http.IncomingMessage, response: http.ServerResponse) {
  let body = '';
  request.on('data', (chunk: Buffer) => {
    body += chunk;
    if (body.length > 1_000_000) request.destroy();
  });
  request.on('end', () => {
    try {
      const { kind, message, stack, time } = JSON.parse(body);
      const when = new Date(time ?? Date.now()).toLocaleTimeString('ko-KR', { hour12: false });
      console.error(`\n[${when}] 엔트리 실행 중 ${plainText(kind ?? '오류')}: ${plainText(message ?? '(메시지 없음)')}`);
      if (stack) console.error(plainText(stack));
    } catch {
      // An unreadable log body does not stop the server.
    }
    response.writeHead(204).end();
  });
}

/** Forwards TTS requests to playentry.org and returns the mp3 (see TTS_PROXY_PATH). */
async function proxyTts(request: http.IncomingMessage, response: http.ServerResponse) {
  const target = `https://playentry.org${request.url}`;
  try {
    const upstream = await fetch(target);
    if (!upstream.ok || !upstream.body) {
      send(response, upstream.status || 502, '.html', '<h1>tts 요청이 playentry.org 에서 실패했습니다</h1>');
      return;
    }
    response.writeHead(200, { 'content-type': upstream.headers.get('content-type') ?? 'audio/mpeg' });
    Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(response);
  } catch (error) {
    send(response, 502, '.txt', `tts 요청을 playentry.org 로 보내지 못했습니다: ${plainText((error as Error).message)}`);
  }
}

/**
 * Proxies one runner file from the CDN onto this origin. In boost mode entryjs loads default images
 * without `crossOrigin` (GEHelper.newSpriteWithCallback), so CDN images taint the canvas and
 * `texImage2D` throws SecurityError.
 */
async function proxyRuntimeFile(url: string, response: http.ServerResponse) {
  const rest = url.slice('/lib/'.length);
  // Only files inside that package are proxied.
  if (rest.split('/').includes('..')) return send(response, 404, '.html', '<h1>404</h1>');
  try {
    const upstream = await fetch(`${CDN}/${rest}`);
    if (!upstream.ok) return send(response, upstream.status, '.html', '<h1>404</h1>');
    const body = Buffer.from(await upstream.arrayBuffer());
    return send(response, 200, path.extname(rest).toLowerCase(), body);
  } catch (error) {
    return send(response, 502, '.html', `<h1>실행기 파일을 CDN 에서 받지 못했습니다: ${(error as Error).message}</h1>`);
  }
}

function send(response: http.ServerResponse, status: number, ext: string, body: string | Buffer) {
  response.writeHead(status, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    // A development server restarted on every edit; cached project.json or debug-ui.js would hide changes.
    'cache-control': 'no-store',
  });
  response.end(body);
}

function sendFile(response: http.ServerResponse, file: string) {
  try {
    send(response, 200, path.extname(file).toLowerCase(), fs.readFileSync(file));
  } catch {
    send(response, 404, '.html', '<h1>404</h1>');
  }
}

function safeName(name: string) {
  return String(name).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 60) || 'project';
}

function countBlocks(node: any): number {
  if (Array.isArray(node)) return node.reduce((sum, item) => sum + countBlocks(item), 0);
  if (!node || typeof node !== 'object' || !node.type) return 0;
  return 1 + countBlocks(node.params ?? []) + countBlocks(node.statements ?? []);
}

export { fileURLToPath };
