/**
 * @fileoverview Static server for `tessvm run`. Browser sources are served as `.ts` with types
 * stripped, so devtools line numbers match the repository.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import {
  assetRoutes,
  debugUiSource,
  findPreactDir,
  withServedAssets,
  DEBUG_UI_PATH,
  PREACT_PATH,
} from '@tess/player';
import type { AssetFile, EntryProject, SourceMap } from '@tess/compiler';
import { playerPage } from './page.ts';
import { prepareIntKernel, prepareKernel, type PrepareResult } from '../kernel/prepare.ts';
import { DEFAULT_STAGE_HEIGHT, DEFAULT_STAGE_WIDTH } from '../runtime/model.ts';

export const DEFAULT_PORT = 2014;

export interface ServeOptions {
  project: EntryProject;
  assets: AssetFile[];
  assetDirs: string[];
  name: string;
  /** Block id → the `.tess` line that made it, for the debug panel. */
  sourceMap?: SourceMap;
  port?: number;
  quality?: number;
  /** Leave unset to follow the project's own `speed`. */
  fps?: number;
  stageWidth?: number;
  stageHeight?: number;
  stats?: boolean;
  reload?: boolean;
  autoStart?: boolean;
  boost?: boolean;
  svg?: boolean;
  /** Off leaves every function on the javascript path. */
  kernel?: boolean;
}

export interface RunningServer {
  url: string;
  port: number;
  /** What the CLI shows as the runner behind this server. */
  runtime: string;
  /** What was built for the page to run its numeric functions in wasm. */
  kernel: PrepareResult;
  /** The integer kernel built for the page, served at `/kernel-int.wasm`. */
  intKernel: PrepareResult;
  close(): Promise<void>;
  update(next: {
    project: EntryProject;
    assets: AssetFile[];
    sourceMap?: SourceMap;
  }): void;
}

const SRC_DIR = fileURLToPath(new URL('../', import.meta.url));
const PIXI_FILE = fileURLToPath(
  new URL('../../node_modules/pixi.js/dist/pixi.mjs', import.meta.url),
);
const DEXIE_FILE = fileURLToPath(
  new URL('../../node_modules/dexie/dist/modern/dexie.mjs', import.meta.url),
);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
};

/**
 * Whether a request really came to this machine's own name. The server listens
 * on the loopback address only, but a page elsewhere can point a name of its own
 * at 127.0.0.1 and then read what is served here as its own origin; the name it
 * used is the one thing that tells the two apart.
 */
function isLoopbackHost(host: string | undefined): boolean {
  if (!host) {
    return false;
  }
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

/** Whether a request carries no origin of its own, or this server's. */
function isOwnOrigin(request: http.IncomingMessage): boolean {
  const origin = request.headers.origin;
  return origin === undefined || origin === `http://${request.headers.host}`;
}

/**
 * The papago calls the `번역` blocks make. This runner is not on entry's site, so
 * the browser refuses to call the api from the page; the request is passed along
 * here instead and comes back same-origin.
 */
const PAPAGO_PREFIX = '/api/expansionBlock/papago/';
const ENTRY_ORIGIN = 'https://playentry.org';
/** The papago endpoints the translate blocks call, after the prefix. */
const PAPAGO_ENDPOINTS = new Set(['translate/n2mt', 'translate/nsmt', 'dect/langs']);

/** The entry url a translate request goes to, or null for any other path. */
export function papagoTarget(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw, ENTRY_ORIGIN);
  } catch {
    return null;
  }
  if (parsed.origin !== ENTRY_ORIGIN || !parsed.pathname.startsWith(PAPAGO_PREFIX)) {
    return null;
  }
  return PAPAGO_ENDPOINTS.has(parsed.pathname.slice(PAPAGO_PREFIX.length))
    ? `${ENTRY_ORIGIN}${parsed.pathname}${parsed.search}`
    : null;
}

/** The expansion api paths the weather, festival, alert and guideline blocks call. */
const EXPANSION_PATHS = [
  /^\/api\/expansionBlock\/weather\/(?:week|hour|now)$/,
  /^\/api\/expansionBlock\/disasterAlert$/,
  /^\/api\/expansionBlock\/ko\/festival\/\d{1,12}$/,
  /^\/api\/expansionBlock\/behaviorConduct\/\d{2}\/\d{5}$/,
  /^\/api\/expansionBlock\/emergencyActionGuidelines\/\d{2}\/\d{5}$/,
];
/** The festival list query: `area`, `month`, then `list=N` or `page`. */
const FESTIVAL_QUERY = /^\?area=\d{1,3}&month=\d{1,2}&(?:list=N|page=\d{1,6})$/;

/** The entry url an expansion block request goes to, or null for anything else. */
export function expansionTarget(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw, ENTRY_ORIGIN);
  } catch {
    return null;
  }
  if (parsed.origin !== ENTRY_ORIGIN) {
    return null;
  }
  if (parsed.pathname === '/api/expansionBlock/ko/festival') {
    return FESTIVAL_QUERY.test(parsed.search) ? `${ENTRY_ORIGIN}${parsed.pathname}${parsed.search}` : null;
  }
  if (parsed.search || !EXPANSION_PATHS.some((pattern) => pattern.test(parsed.pathname))) {
    return null;
  }
  return `${ENTRY_ORIGIN}${parsed.pathname}`;
}

/** The request path with its escapes decoded, or null when they are malformed. */
export function requestPath(raw: string | undefined): string | null {
  try {
    return decodeURIComponent((raw ?? '/').split('?')[0] ?? '/');
  } catch {
    return null;
  }
}
/** Entry gives the api this long before it takes the default answer (`callApi`). */
const API_TIMEOUT_MS = 3000;

/** Every control character but tab and line feed. */
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/**
 * Text on its way to the terminal. Control characters are dropped so a message
 * cannot move the cursor or repaint the line it is printed on; tabs and line
 * breaks stay, since a stack trace is read by its lines.
 */
function plainText(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return text.replace(CONTROL_CHARS, ' ');
}

export async function serveVm(options: ServeOptions): Promise<RunningServer> {
  let routes = assetRoutes(options.assets, options.assetDirs);
  let served = withServedAssets(options.project, routes.rewrites);
  let projectJson = JSON.stringify(served);
  let kernel: PrepareResult =
    options.kernel === false
      ? { kernel: null, reason: '껐습니다 (--no-kernel)' }
      : prepareKernel(served);
  let intKernel: PrepareResult =
    options.kernel === false
      ? { kernel: null, reason: '껐습니다 (--no-kernel)' }
      : prepareIntKernel(served);
  let sourceMapJson = JSON.stringify(options.sourceMap ?? {});
  const preactDir = findPreactDir();
  const listeners = new Set<http.ServerResponse>();

  const server = http.createServer((request, response) => {
    const url = requestPath(request.url);
    if (url === null) {
      return send(response, 400, 'text/plain', 'bad request');
    }

    // The work being run is served here, and so is every file under `/vm/`.
    // A page that reached this port under a name of its own is not the run page.
    if (!isLoopbackHost(request.headers.host)) {
      return send(response, 403, 'text/plain', 'forbidden');
    }

    if (url === '/' || url === '/index.html') {
      return send(response, 200, MIME['.html']!, playerPage({
        name: options.name,
        quality: options.quality ?? 1,
        fps: options.fps,
        stats: options.stats ?? true,
        reload: options.reload ?? false,
        autoStart: options.autoStart ?? false,
        boost: options.boost ?? false,
        svg: options.svg ?? true,
        kernel: options.kernel !== false,
        stageWidth: options.stageWidth ?? DEFAULT_STAGE_WIDTH,
        stageHeight: options.stageHeight ?? DEFAULT_STAGE_HEIGHT,
      }));
    }

    if (url === '/project.json') {
      return send(response, 200, MIME['.json']!, projectJson);
    }

    if (url === '/kernel.wasm' || url === '/kernel-int.wasm') {
      const prepared = url === '/kernel.wasm' ? kernel : intKernel;
      const built = prepared.kernel;
      if (!built) {
        return send(response, 404, 'text/plain', prepared.reason);
      }
      response.writeHead(200, {
        'content-type': 'application/wasm',
        'content-length': built.wasm.byteLength,
        // The page plans its own kernel and takes this one only when the two
        // plans are the same, so the mark travels with the module.
        'x-tessvm-kernel': built.fingerprint,
        'cache-control': 'no-store',
      });
      return void response.end(built.wasm);
    }

    if (url === '/sourcemap.json') {
      return send(response, 200, MIME['.json']!, sourceMapJson);
    }

    const papago = request.method === 'GET'
      ? (papagoTarget(request.url ?? '') ?? expansionTarget(request.url ?? ''))
      : null;
    if (papago) {
      return void passToEntry(papago, response);
    }

    if (request.method === 'POST' && url === '/__log') {
      // Anything that is not the run page itself has an origin of its own here,
      // and this endpoint writes what it is sent into the terminal.
      if (!isOwnOrigin(request)) {
        return send(response, 403, 'text/plain', 'forbidden');
      }
      return receiveLog(request, response);
    }

    // The debug panel and the preact it uses: same file, same url as the entry runner.
    if (url === DEBUG_UI_PATH) {
      return send(response, 200, MIME['.js']!, debugUiSource());
    }
    if (preactDir && url.startsWith(PREACT_PATH)) {
      const file = path.join(preactDir, url.slice(PREACT_PATH.length));
      if (file.startsWith(preactDir) && fs.existsSync(file)) {
        return sendFile(response, file, MIME['.mjs']!);
      }
      return send(response, 404, 'text/plain', 'not found');
    }

    if (url === '/__reload') {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      response.write('\n');
      listeners.add(response);
      request.on('close', () => listeners.delete(response));
      return undefined;
    }

    if (url === '/vm/pixi.mjs') {
      return sendFile(response, PIXI_FILE, MIME['.mjs']!);
    }

    if (url === '/vm/dexie.mjs') {
      return sendFile(response, DEXIE_FILE, MIME['.mjs']!);
    }

    if (url.startsWith('/vm/')) {
      const relative = url.slice('/vm/'.length);
      const file = path.join(SRC_DIR, relative);
      if (!file.startsWith(SRC_DIR) || !fs.existsSync(file)) {
        return send(response, 404, 'text/plain', 'not found');
      }
      const source = fs.readFileSync(file, 'utf-8');
      const code = file.endsWith('.ts') ? stripTypeScriptTypes(source, { mode: 'strip' }) : source;
      return send(response, 200, MIME['.js']!, code);
    }

    const asset = routes.files.get(url);
    if (asset && fs.existsSync(asset)) {
      return sendFile(response, asset, MIME[path.extname(asset).toLowerCase()] ?? 'application/octet-stream');
    }

    return send(response, 404, 'text/plain', 'not found');
  });

  const port = await listen(server, options.port ?? DEFAULT_PORT);
  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    runtime: 'tessvm (PixiJS)',
    get kernel() {
      return kernel;
    },
    get intKernel() {
      return intKernel;
    },
    async close() {
      for (const listener of listeners) {
        listener.end();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    update(next) {
      routes = assetRoutes(next.assets, options.assetDirs);
      served = withServedAssets(next.project, routes.rewrites);
      projectJson = JSON.stringify(served);
      sourceMapJson = JSON.stringify(next.sourceMap ?? {});
      kernel = options.kernel === false
        ? { kernel: null, reason: '껐습니다 (--no-kernel)' }
        : prepareKernel(served);
      intKernel = options.kernel === false
        ? { kernel: null, reason: '껐습니다 (--no-kernel)' }
        : prepareIntKernel(served);
      for (const listener of listeners) {
        listener.write('data: reload\n\n');
      }
    },
  };
}

/**
 * Hands one api request to entry and the answer back, unchanged. Only the paths
 * the translate and expansion blocks use are passed on, and only to entry's own host.
 */
async function passToEntry(target: string, response: http.ServerResponse): Promise<void> {
  try {
    const answer = await fetch(target, {
      // Entry answers this api for its own pages only, and the page it is
      // standing in for here is the work's — the referer says so.
      headers: { accept: 'application/json', referer: `${ENTRY_ORIGIN}/` },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    send(response, answer.status, MIME['.json']!, await answer.text());
  } catch {
    // Offline or slower than entry itself waits: the block takes its own default.
    send(response, 502, MIME['.json']!, '{}');
  }
}

/** Prints an error the browser hit into the terminal this server runs in. */
function receiveLog(request: http.IncomingMessage, response: http.ServerResponse): void {
  let body = '';
  request.on('data', (chunk: Buffer) => {
    body += chunk;
    if (body.length > 1_000_000) {
      request.destroy();
    }
  });
  request.on('end', () => {
    try {
      const { kind, message, stack, time } = JSON.parse(body);
      const when = new Date(time ?? Date.now()).toLocaleTimeString('ko-KR', { hour12: false });
      console.error(`\n[${when}] ${plainText(kind) || '오류'}: ${plainText(message) || '(메시지 없음)'}`);
      if (stack) {
        console.error(plainText(stack));
      }
    } catch {
      // An unreadable body is not worth stopping the server for.
    }
    response.writeHead(204).end();
  });
}

function send(response: http.ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  response.end(body);
}

function sendFile(response: http.ServerResponse, file: string, type: string): void {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    // The file went away between the check and here.
    return send(response, 404, 'text/plain', 'not found');
  }
  response.writeHead(200, {
    'content-type': type,
    'content-length': size,
    'cache-control': 'no-cache',
  });
  fs.createReadStream(file).pipe(response);
}

/** Keeps the same port between runs when it is free, so bookmarks survive. */
function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        server.removeListener('error', onError);
        server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
        return;
      }
      reject(error);
    };
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', onError);
      resolve((server.address() as AddressInfo).port);
    });
  });
}
