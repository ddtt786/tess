/**
 * HTML template and loader for running compiled Entry works in the browser: third-party scripts
 * (`THIRD_PARTY_SCRIPTS`) first, then the entryjs core from the local package or CDN, since entryjs
 * relies on those globals. Falls back to a playentry.org notice on failure.
 */

import { DEBUG_PANEL_STYLE } from './debug-style.ts';

// createjs must stay on the 2015.11.26 bundle (EaselJS 0.8.2). In EaselJS 1.0.0
// cache() no longer sets _cacheScale/_cacheOffsetX/_cacheOffsetY, which
// DisplayObject.getBounds() still reads, so every cached object reports 0x0
// bounds and collision blocks always return false. See AI_README.md.
/**
 * CDN urls of third-party libraries that must be global before `entry.min.js` runs.
 *
 * @example
 * ```typescript
 * THIRD_PARTY_SCRIPTS.forEach(scriptUrl => addScriptTag(scriptUrl));
 * ```
 */
export const THIRD_PARTY_SCRIPTS = [
  'https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js',
  'https://cdn.jsdelivr.net/npm/createjs@1.0.1/builds/createjs-2015.11.26.min.js',
  'https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js',
  'https://cdn.jsdelivr.net/npm/jquery-ui-dist@1.13.2/jquery-ui.min.js',
  'https://cdn.jsdelivr.net/npm/velocity-animate@1.5.2/velocity.min.js',
  'https://cdn.jsdelivr.net/npm/react@16.14.0/umd/react.production.min.js',
  'https://cdn.jsdelivr.net/npm/react-dom@16.14.0/umd/react-dom.production.min.js',
  'https://cdn.jsdelivr.net/npm/@entrylabs/tool@2.0.9/dist/entry-tool.js',
  'https://cdn.jsdelivr.net/npm/@entrylabs/legacy-video@1.0.1/dist/index.js',
];

export const THIRD_PARTY_STYLE = 'https://cdn.jsdelivr.net/npm/@entrylabs/tool@2.0.9/dist/entry-tool.css';

// @font-face definitions of Entry's Korean fonts. playentry.org adds them separately from entryjs,
// so without this CSS fonts like `DungGeunMo` fall back to the default (files come from Entry's public CDN).
// Source list: https://entry-cdn.pstatic.net/uploads/fonts/fonts_2023_10.css
const ENTRY_FONTS_BASE = 'https://entry-cdn.pstatic.net/uploads/fonts';

// Each font CSS is linked directly; the bundle file is an @import list that costs another
// round trip, so the first frame would use fallback fonts.
export const ENTRY_FONT_STYLES = [
  'nanum_gothic', 'jejuhallasan_2023', 'kopubbatang_2023', 'nanumgothiccoding_2023',
  'nanummyeongjo_2023', 'nanumpenscript_2023', 'designhouse_2023', 'dunggeunmo_2023',
  'jalnan_2023', 'square_round_2023', 'uhbeemysen_2023', 'SDComicStencil_2023',
  'SDChildfundkorea_2023', 'SDCinemaTheater_2023', 'SDMapssi_2023', 'SDShabang_2023',
  'SDWoodcarving_2023', 'SDYongbi_2023', 'notosans_2023', 'nanumbarunpen_2023',
  'maruburi_2023', 'd2coding_2023',
].map((name) => `${ENTRY_FONTS_BASE}/${name}.css`);

/**
 * Files entryjs needs, in Entry's documented load order.
 *
 * @example
 * ```typescript
 * const runtimeUrls = RUNTIME_FILES.map(file => `${libBase}/${file}`);
 * ```
 */
export const RUNTIME_FILES = [
  'extern/util/filbert.js',
  'extern/util/CanvasInput.js',
  'extern/util/ndgmr.Collision.js',
  'extern/util/handle.js',
  'extern/util/bignumber.min.js',
  'extern/lang/ko.js',
  'extern/util/static.js',
  'dist/entry.min.js',
];

export const RUNTIME_STYLE = 'dist/entry.css';

// Debug panel UI and its preact, both ESM served separately.
export const DEBUG_UI_PATH = '/debug-ui.js';
export const PREACT_PATH = '/preact/';

/** Tab icon: assets/logo/app-icon.svg. */
const FAVICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#16D799"/><g transform="translate(0 -7)"><path d="M70 90 C 79 104, 84 108, 84 116 C 84 121, 82 124, 77.64 128 L 122.36 128 C 118 124, 116 121, 116 116 C 116 108, 121 104, 130 90 Z" fill="#FFFFFF"/><circle cx="100" cy="148" r="30" fill="#FFFFFF"/><circle cx="100" cy="148" r="11" fill="#16D799"/><rect x="36" y="36" width="128" height="60" rx="22" fill="#FFFFFF"/><rect x="30" y="58" width="18" height="6" rx="3" fill="#16D799"/><rect x="152" y="58" width="18" height="6" rx="3" fill="#16D799"/><rect x="30" y="69" width="18" height="6" rx="3" fill="#16D799"/><rect x="152" y="69" width="18" height="6" rx="3" fill="#16D799"/></g></svg>',
)}`;

const escapeHtml = (text: unknown) => String(text)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

/**
 * A value as a JS literal safe inside `<script>`, where HTML escaping does not apply and `</script`
 * would end the script.
 */
const jsValue = (value: unknown) => JSON.stringify(value ?? null)
  .replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');

/**
 * Options for rendering the run page.
 *
 * @example
 * ```typescript
 * const options: PlayerPageOptions = {
 *   name: '마이 프로젝트',
 *   base: '/lib',
 *   summary: { scenes: 1, objects: 2, blocks: 10 },
 *   entName: 'project.ent',
 *   reload: true
 * };
 * ```
 */
export interface PlayerPageOptions {
  name: string;
  /** Base path of entryjs files (`/lib` or a CDN url). */
  base: string;
  /** Base path of Entry's default images and sounds; must be same-origin (`/lib`) in boost mode for WebGL. */
  mediaBase?: string;
  summary: { scenes: number; objects: number; blocks: number };
  entName: string;
  /** Whether the page reloads after each server compile. */
  reload?: boolean;
  /** Whether boost mode (WebGL/PIXI renderer) is on. */
  boost?: boolean;
}

/**
 * Full HTML page that runs the work.
 *
 * @param options page options
 * @returns HTML
 *
 * @example
 * ```typescript
 * const htmlContent = playerPage(options);
 * response.end(htmlContent);
 * ```
 */
export function playerPage({
  name, base, mediaBase = base, summary, entName, reload = true, boost = false,
}: PlayerPageOptions): string {
  // crossorigin="anonymous" keeps real messages and stacks for errors thrown in cross-origin CDN
  // scripts (otherwise just "Script error."); jsDelivr and unpkg send ACAO *.
  // Every inserted value goes through escapeHtml (attributes, text) or jsValue (inside `<script>`).
  const libBase = escapeHtml(base);
  const thirdPartyScripts = THIRD_PARTY_SCRIPTS
    .map((url) => `<script src="${escapeHtml(url)}" crossorigin="anonymous"></script>`)
    .join('\n    ');
  const runtimeScripts = RUNTIME_FILES
    .map((file) => `<script src="${libBase}/${escapeHtml(file)}" crossorigin="anonymous"></script>`)
    .join('\n    ');
  const fontStyles = ENTRY_FONT_STYLES
    .map((url) => `<link rel="stylesheet" href="${escapeHtml(url)}">`)
    .join('\n');

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(name)} — Tess</title>
<link rel="icon" href="${FAVICON}">
<link rel="stylesheet" href="${escapeHtml(THIRD_PARTY_STYLE)}">
<link rel="stylesheet" href="${libBase}/${escapeHtml(RUNTIME_STYLE)}">
${fontStyles}
<style>
  :root { color-scheme: light dark; }
  html, body { height: 100%; }
  body {
    margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    background: #f4f5f7; color: #16181d;
    display: flex; flex-direction: column; overflow: hidden;
  }
  @media (prefers-color-scheme: dark) { body { background: #16181d; color: #e8eaee; } }
  /* Shifts the header and workspace left by the open debug panel width so the panel never covers
     content (JS sets the value). */
  header {
    display: flex; align-items: baseline; gap: 12px; padding: 12px 18px; border-bottom: 1px solid #0002;
    flex: none; box-sizing: border-box; padding-right: calc(18px + var(--debug-panel-width));
  }
  header h1 { font-size: 16px; margin: 0; }
  header .summary { font-size: 13px; opacity: .7; }
  header .reload-status { font-size: 12px; opacity: .55; }
  header a { margin-left: auto; font-size: 13px; }
  /* entry.css's .entry.minimize targets the site's corner preview and hard-codes max-height,
     padding-top and height: 100%, which push the runner off-screen or clip it. The #workspace id
     selector outranks the class, so those values are reset and flex fills the remaining height. */
  #workspace {
    flex: 1 1 auto; min-height: 0; height: auto; padding-top: 0; max-height: none;
    box-sizing: border-box; padding-right: var(--debug-panel-width);
    transition: padding-right .15s ease-out;
  }
  /* .entryCanvasWorkspace hard-codes a 268px width for minimize mode; the #entryCanvas id selector
     overrides it. window.tessLayoutCanvas computes the displayed size in pixels (letterbox). */
  #entryCanvas { display: block; margin: 0 auto; }
  #fallback { display: none; max-width: 640px; margin: 40px auto; padding: 24px 28px; border-radius: 12px;
              background: #fff; box-shadow: 0 1px 3px #0002; line-height: 1.7; }
  @media (prefers-color-scheme: dark) { #fallback { background: #21242b; } }
  #fallback h2 { margin-top: 0; font-size: 17px; }
  #fallback code { background: #0001; padding: 1px 5px; border-radius: 4px; }
  #fallback ol { padding-left: 20px; }
  ${DEBUG_PANEL_STYLE}

  /* Separates stop and pause, which are easy to mis-click when adjacent. */
  .entryEngineMinimize .entryStopButtonMinimize { margin-right: 20px; }

  /* Browsers block audio until the user interacts with the page (autoplay policy, including
     createjs's AudioContext), so sounds at when start would be muted. This gate asks for a click
     before running and uses it as the required user interaction. */
  #start-gate {
    position: fixed; inset: 0; z-index: 900;
    display: flex; align-items: center; justify-content: center;
    background: #10131acc; cursor: pointer;
  }
  #start-gate-card {
    display: flex; align-items: center; gap: 8px;
    color: #fff; font-size: 15px; padding: 14px 24px; border-radius: 999px;
    background: #ffffff22; border: 1px solid #ffffff55; backdrop-filter: blur(2px);
  }
  #start-gate-card .icon { font-size: 13px; }
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(name)}</h1>
  <span class="summary">장면 ${summary.scenes} · 오브젝트 ${summary.objects} · 블록 ${summary.blocks}</span>
  ${reload ? '<span class="reload-status" id="reload-status">자동 새로고침 켜짐</span>' : ''}
  <button id="debug-toggle" class="debug-toggle-btn" type="button">
    디버그 <span id="debug-badge" class="badge" hidden>0</span>
  </button>
  <a href="/${escapeHtml(entName)}" download>작품 파일(.ent) 내려받기</a>
</header>

<div id="workspace"></div>

<div id="start-gate" role="button" tabindex="0" aria-label="클릭하거나 아무 키나 눌러서 시작">
  <div id="start-gate-card"><span class="icon">▶</span> 클릭하거나 아무 키나 눌러서 시작</div>
</div>

<aside id="debug-panel" aria-hidden="true"></aside>

<section id="fallback">
  <h2>엔트리 실행기를 불러오지 못했습니다</h2>
  <p>작품은 정상적으로 컴파일됐습니다. 실행기(entryjs)만 못 가져왔습니다.</p>
  <ol>
    <li>인터넷이 막혀 있다면 <code>pnpm add -D @entrylabs/entry</code> 로 설치한 뒤 다시 <code>run</code> 하세요.
        entryjs 본체는 설치돼 있으면 그 파일을 쓰지만, 서드파티 라이브러리(createjs 등)는
        여전히 인터넷에서 받아야 한다.</li>
    <li>또는 위의 <b>작품 파일(.ent) 내려받기</b> 를 눌러 받은 뒤,
        <a href="https://playentry.org/ws/new" target="_blank" rel="noreferrer">playentry.org</a> 에서
        <b>불러오기 → 오프라인 작품 불러오기</b> 로 열면 됩니다.</li>
  </ol>
  <p id="fallback-reason" style="opacity:.7; font-size:13px"></p>
</section>


<script>
// The debug UI is a deferred module; load errors raised before it loads are collected here.
(function () {
  const pending = [];
  let sink = null;

  window.tessDebugSink = (fn) => {
    sink = fn;
    for (const item of pending.splice(0)) sink(item);
  };
  window.tessReportError = function reportError(kind, error) {
    const item = {
      kind: String(kind),
      message: (error && error.message) || String(error),
      stack: (error && error.stack) || '',
      time: Date.now(),
    };
    if (sink) sink(item); else pending.push(item);
    fetch('/__log', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(item),
    }).catch(() => {});
  };

  // createjs often throws this while preloading sounds; playback is unaffected.
  const benign = (message) => /setPlaybackResource is not a function/.test(message ?? '');

  window.addEventListener('error', (event) => {
    if (benign(event.message) || benign(event.error?.message)) return;
    if (event.target && event.target !== window && !event.message) {
      const what = event.target.src || event.target.href || '리소스';
      window.tessReportError('로딩 실패', new Error(what + ' 를 불러오지 못했습니다.'));
      return;
    }
    window.tessReportError('실행 오류', event.error || new Error(event.message));
  }, true);

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    if (reason && reason.tessAlreadyReported) return; // already reported by stopProjectWithToast
    if (benign(reason && reason.message)) return;
    window.tessReportError('처리되지 않은 Promise 거부', reason instanceof Error ? reason : new Error(String(reason)));
  });

  // May be called before the debug UI loads, so it starts as a no-op.
  window.tessLayoutCanvas = () => {};
  window.tessHighlightBlock = () => {};
  window.tessRenderProjectDebug = () => {};
  window.tessPatchEnvironmentBlocks = () => {};
})();
</script>
${thirdPartyScripts}
<script>
  window.EntrySoundEditor = window.EntrySoundEditor || {};
  window.EntryPaint = window.EntryPaint || {};
</script>
<script>
(function () {
  // Under the autoplay policy AudioContext starts 'suspended' until a real user interaction.
  // createjs unlocks it on document click only when "ontouchstart" in window, so desktop browsers
  // never unlock; it is unlocked here explicitly on interaction.
  const unlock = () => {
    try {
      const ctx = window.createjs && createjs.WebAudioPlugin && createjs.WebAudioPlugin.context;
      if (!ctx) return; // not created yet; retried on the next interaction
      if (ctx.state !== 'running') {
        const source = ctx.createBufferSource();
        source.buffer = ctx.createBuffer(1, 1, 22050);
        source.connect(ctx.destination);
        source.start(0);
        ctx.resume && ctx.resume();
      }
      if (ctx.state === 'running') detach();
    } catch (e) { /* retried on the next interaction */ }
  };
  const events = ['mousedown', 'click', 'touchstart', 'keydown'];
  const detach = () => events.forEach((type) => document.removeEventListener(type, unlock, true));
  events.forEach((type) => document.addEventListener(type, unlock, true));
})();
</script>
${runtimeScripts}
<script type="module" src="${DEBUG_UI_PATH}"></script>
<script type="module">
(async function () {
  const showFallback = (reason) => {
    document.getElementById('workspace').style.display = 'none';
    document.getElementById('fallback').style.display = 'block';
    document.getElementById('fallback-reason').textContent = reason;
    document.getElementById('start-gate')?.remove();
  };

  if (typeof window.Entry === 'undefined' || typeof window.Entry.init !== 'function') {
    showFallback('entryjs 를 불러오지 못했습니다 (라이브러리 로딩 실패). 인터넷 연결을 확인하세요.');
    return;
  }

  // ------------------------------------------------------------------
  // Replaces Entry.Utils.stopProjectWithToast, which shows Entry's own toast and highlights
  // blocks only meaningful in workspace mode:
  //   1) Entry's popup is never shown,
  //   2) the error goes to the debug panel log by kind (IncompatibleError/OfflineError/other),
  //   3) the source map (/sourcemap.json) locates the .tess origin of the block, which is
  //      appended to the message and highlighted in the debug panel.
  // ------------------------------------------------------------------
  const interceptRuntimeErrors = (sourceMap) => {
    if (Entry.toast) {
      Entry.toast.alert = function (title, message) {
        const text = Array.isArray(message) ? message.join(' ') : String(message ?? '');
        window.tessReportError(String(title || '알림'), new Error(text));
      };
      // Entry.toast.warning shows informational popups (e.g. the 5000-item list limit in
      // listVariable.js _showListFullWarning). They only cover the viewer, so they are not shown;
      // real errors are still caught by alert above and stopProjectWithToast below.
      Entry.toast.warning = function () {};
    }
    if (!Entry.Utils) return;
    Entry.Utils.stopProjectWithToast = async function (scope, type, err) {
      const kind = type || 'Runtime Error';
      const block = scope && scope.block;
      const blockId = block && (block.id || (typeof block.getId === 'function' && block.getId()));

      let objectName = '';
      try {
        const code = block && typeof block.getCode === 'function' && block.getCode();
        if (code && code.object) objectName = code.object.name || code.object.id || '';
      } catch (e) { /* continue without the object name */ }

      const loc = (blockId && sourceMap[blockId]) || null;
      const where = loc
        ? (loc.file ? loc.file + ':' : '') + loc.line + ':' + loc.column
        : (blockId ? '컴파일된 블록 ' + blockId : '위치를 알 수 없음');
      const label = [objectName, block && block.type].filter(Boolean).join(' / ');
      const friendlyMessage = blockId && window.tessDescribeListIndexError
        ? window.tessDescribeListIndexError(blockId, err)
        : null;
      const baseMessage = friendlyMessage || (err && err.message) || kind;

      const error = new Error((label ? label + ' — ' : '') + baseMessage + ' (' + where + ')');
      if (err && err.stack) error.stack = err.stack;
      error.tessAlreadyReported = true;

      window.tessReportError(kind, error);
      if (blockId) window.tessHighlightBlock(blockId);

      try {
        if (Entry.engine && Entry.engine.isState && Entry.engine.isState('run') && Entry.engine.toggleStop) {
          await Entry.engine.toggleStop();
        }
      } catch (e) { /* the error is still rethrown below */ }

      throw error; // rethrown: the entryjs runner needs it to end this thread
    };
  };

  // ------------------------------------------------------------------
  // Canvases do not redraw when fonts arrive late, so the work's fonts are loaded before running.
  // document.fonts lacks a font until its CSS arrives, so the CSS is awaited first.
  const waitForFontStyles = () => {
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')]
      .filter((link) => link.href.includes('/uploads/fonts/') && !link.sheet);
    if (links.length === 0) return Promise.resolve();
    return Promise.race([
      Promise.all(links.map((link) => new Promise((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
      }))),
      // Do not wait indefinitely; running must start even where the CDN is blocked.
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  };

  const preloadTextFonts = async (project) => {
    const fonts = new Set(
      (project.objects ?? [])
        .filter((object) => object.objectType === 'textBox' && object.entity?.font)
        .map((object) => object.entity.font),
    );
    if (fonts.size === 0) return;
    await waitForFontStyles();
    await Promise.all([...fonts].map((font) => document.fonts.load(font).catch(() => {})));
    await document.fonts.ready.catch(() => {});
  };

  // Running starts from the start-gate click/key, which satisfies the autoplay policy so sounds at
  // when start play. The gate stays until waitForSoundsLoaded finishes (below), so the run does not
  // appear started while mp3s are still loading.
  const waitForStartGate = () => new Promise((resolve) => {
    const gate = document.getElementById('start-gate');
    if (!gate) { resolve(); return; }
    const dismiss = () => {
      gate.removeEventListener('click', dismiss);
      gate.removeEventListener('keydown', dismiss);
      resolve();
    };
    gate.addEventListener('click', dismiss);
    gate.addEventListener('keydown', dismiss);
    gate.focus();
  });

  // Entry.loadProject only queues each sound on Entry.soundQueue (shared PreloadJS queue) without
  // waiting (entryjs util/init.js), so running at once would play sounds with no data yet. The queue
  // fires 'soundLoaded' when all arrive (loadCallback), so running waits for it, with a timeout like
  // entryjs's 3s per sound (Entry.initSound setTimeout) in case a file never loads (e.g. 404).
  const waitForSoundsLoaded = () => new Promise((resolve) => {
    const queue = window.Entry && Entry.soundQueue;
    if (!queue || queue.loadComplete || !queue.urls || queue.urls.size === 0) { resolve(); return; }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      Entry.removeEventListener('soundLoaded', finish);
      clearTimeout(timer);
      resolve();
    };
    Entry.addEventListener('soundLoaded', finish);
    const timer = setTimeout(finish, 8000);
  });

  try {
    const project = await (await fetch('/project.json')).json();
    const sourceMap = await (await fetch('/sourcemap.json')).json().catch(() => ({}));
    window.tessSourceMap = sourceMap;
    window.tessRenderProjectDebug(project);
    await preloadTextFonts(project);
    Entry.init(document.getElementById('workspace'), {
      type: 'minimize',
      libDir: ${jsValue(mediaBase)},
      // baseUrl is left unset: entryjs defaults it to location.origin (util/init.js
      // setDefaultPathsFromOptions), so 'AI' blocks such as tts (block_ai_utilize_tts.js) request this
      // server (/api/expansionBlock/tts/read.mp3), which proxies to playentry.org. Pointing baseUrl at
      // playentry.org directly would fail on CORS. Entry's default images (entryDir) are static files
      // and unaffected.
      // entryjs builds mediaFilePath as \`\${libDir}/@entrylabs/entry/images/\` (entryDir default
      // '/@entrylabs/entry'), but base already points at the package folder, so the path would double and
      // Entry's built-in images (rotation/resize handles, axes) would 404. An empty entryDir makes
      // mediaFilePath use images/ directly under base.
      entryDir: '',
      fonts: [],
      // Boost mode = PIXI (WebGL) renderer. The editor cannot enable it, but the runner switches to it
      // with this option (GEHelper.INIT).
      useWebGL: ${jsValue(boost)},
    });
    // Entry.init creates a new Entry.toast each time (entryjs util/init.js), so
    // interceptRuntimeErrors must run after Entry.init, on the Entry.toast that stays in use.
    interceptRuntimeErrors(sourceMap);
    // Replaces the boost/device/touch condition blocks with the values chosen in the debug panel.
    // Must be called after Entry.init fills the block definitions (Entry.block).
    window.tessPatchEnvironmentBlocks();
    Entry.loadProject(project);
    requestAnimationFrame(() => window.tessLayoutCanvas());
    await waitForStartGate();
    const gate = document.getElementById('start-gate');
    const gateCard = document.getElementById('start-gate-card');
    const soundsReady = waitForSoundsLoaded();
    // The click is received (enough to unlock audio), but if sound data has not arrived the gate stays
    // with a notice until running, so silence is not mistaken for a fault.
    if (gateCard && window.Entry?.soundQueue?.urls?.size > 0 && !Entry.soundQueue.loadComplete) {
      gateCard.textContent = '소리를 불러오는 중…';
    }
    await soundsReady;
    gate && gate.remove();
    Entry.engine && Entry.engine.toggleRun && Entry.engine.toggleRun();
  } catch (error) {
    showFallback('작품을 실행하는 중 문제가 생겼습니다: ' + error.message);
    window.tessReportError('초기화 오류', error);
  }
})();
${reload ? `
(function () {
  const status = document.getElementById('reload-status');
  const source = new EventSource('/__reload');
  source.addEventListener('reload', () => location.reload());
  source.addEventListener('open', () => { if (status) status.textContent = '자동 새로고침 켜짐'; });
  source.addEventListener('error', () => { if (status) status.textContent = '자동 새로고침 연결 끊김'; });
})();` : ''}
</script>
</body>
</html>
`;
}
