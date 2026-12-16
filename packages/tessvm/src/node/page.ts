/**
 * @fileoverview Run page HTML: native ES modules with type-stripped `.ts`, an import map for
 * `pixi.js`, and Entry's font CSS.
 */
import { DEBUG_PANEL_STYLE, DEBUG_UI_PATH, ENTRY_FONT_STYLES } from '@tess/player';
import { ASK_FIELD_STYLE } from '../web/ask-style.ts';
import { CHART_WINDOW_STYLE } from '../web/chart-view.ts';
import { EXTRAS_DIALOG_STYLE } from '../web/extras.ts';

export interface PageOptions {
  name: string;
  quality: number;
  /** Leave undefined to follow the project's own `speed`. */
  fps?: number;
  stats: boolean;
  reload: boolean;
  autoStart: boolean;
  boost: boolean;
  svg: boolean;
  /** Off leaves every function on the block runner's own path. */
  kernel: boolean;
  stageWidth: number;
  stageHeight: number;
}

const STYLE = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; margin: 0; }
body {
  display: flex; flex-direction: column; background: #14161a; color: #e8eaed;
  font: 13px/1.5 system-ui, -apple-system, 'Segoe UI', 'Noto Sans KR', sans-serif;
}
header {
  display: flex; align-items: center; gap: 10px; padding: 8px 12px; flex-wrap: wrap;
  background: #1c1f24; border-bottom: 1px solid #2b2f36;
  box-sizing: border-box; padding-right: calc(12px + var(--debug-panel-width));
}
header .title { font-weight: 600; margin-right: auto; }
button {
  font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid #3a3f47;
  background: #23272e; color: inherit; cursor: pointer;
}
button:hover { background: #2c313a; }
button.primary { background: #4f80ff; border-color: #4f80ff; color: #fff; }
label { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
select, input[type=number] {
  font: inherit; background: #23272e; color: inherit; border: 1px solid #3a3f47;
  border-radius: 6px; padding: 3px 6px;
}
input[type=number] { width: 64px; }
/* The stage host fills the area on its own (place-items stays at stretch), so
   its size never follows the canvas it holds — a canvas-sized host would feed
   its own size back into the ResizeObserver that fits the canvas. The right
   padding is the room the debug panel takes; the same observer re-fits the
   canvas when the panel opens. */
main {
  flex: 1; display: grid; min-height: 0;
  padding: 12px calc(12px + var(--debug-panel-width)) 34px 12px;
  transition: padding-right .15s ease-out;
}
#stage { min-width: 0; min-height: 0; position: relative; }
/* The work waits behind this until it is started, the way entry's player does. */
#tessvm-cover {
  position: absolute; inset: 0; z-index: 2; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 12px; background: #00000059;
}
#tessvm-cover[hidden] { display: none !important; }
#tessvm-start {
  width: 88px; height: 88px; padding: 0; border: 0; border-radius: 50%;
  background: #fff; color: #4f80ff; cursor: pointer; display: grid;
  place-items: center; box-shadow: 0 6px 24px #0007;
  transition: transform .12s ease-out;
}
#tessvm-start:hover { transform: scale(1.06); }
#tessvm-start:disabled { opacity: .5; cursor: default; transform: none; }
#tessvm-start svg { width: 40px; height: 40px; margin-left: 5px; fill: currentColor; }
.tessvm-stage { position: relative; width: 100%; height: 100%; display: grid; place-items: center; }
.tessvm-stage canvas { display: block; box-shadow: 0 8px 30px #0008; }
${ASK_FIELD_STYLE}
${CHART_WINDOW_STYLE}
${EXTRAS_DIALOG_STYLE}
.tessvm-stats {
  position: absolute; right: 0; bottom: -22px; padding: 0 4px; border-radius: 4px;
  color: #8b93a1; font-size: 11px; font-variant-numeric: tabular-nums; pointer-events: none;
  white-space: nowrap;
}
.tessvm-frame { position: relative; }
#tessvm-error {
  position: absolute; inset: auto 12px 12px 12px; padding: 10px 12px; border-radius: 8px;
  background: #46161a; border: 1px solid #7d2b31; white-space: pre-wrap; display: none;
  max-height: 40vh; overflow: auto; font-family: ui-monospace, monospace;
}
${DEBUG_PANEL_STYLE}

/* The panel is light unless the browser asks for dark; this page is always dark. */
#debug-panel { background: #1c1f26; color: #e8eaee; }
.debug-toggle-btn { border-color: #3a3f47; background: #23272e; }
.debug-toggle-btn:hover { background: #2c313a; }
`;

export function playerPage(options: PageOptions): string {
  const config = jsValue({
    quality: options.quality,
    fps: options.fps ?? null,
    showStats: options.stats,
    autoStart: options.autoStart,
    boost: options.boost,
    svg: options.svg,
    kernel: options.kernel,
    stageWidth: options.stageWidth,
    stageHeight: options.stageHeight,
  });
  const fonts = ENTRY_FONT_STYLES.map(
    (url) => `<link rel="stylesheet" href="${escapeHtml(url)}">`,
  ).join('\n');
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.name)} — tessvm</title>
${fonts}
<style>${STYLE}</style>
<script type="importmap">
{"imports": {"pixi.js": "/vm/pixi.mjs", "dexie": "/vm/dexie.mjs"}}
</script>
</head>
<body>
<header>
  <span class="title">${escapeHtml(options.name)}</span>
  <button id="run" class="primary">시작</button>
  <button id="stop">정지</button>
  <label>화질
    <select id="quality">
      <option value="1">1×</option>
      <option value="2">2×</option>
      <option value="4">4×</option>
    </select>
  </label>
  <label>무대
    <input id="stage-w" type="number" min="16" max="4096" step="1">
    ×
    <input id="stage-h" type="number" min="16" max="4096" step="1">
    <button id="stage-apply">적용</button>
    <button id="stage-reset">480×270</button>
  </label>
  <button id="debug-toggle" class="debug-toggle-btn" type="button">
    디버그 <span id="debug-badge" class="badge" hidden>0</span>
  </button>
</header>
<main>
  <div id="stage">
    <div id="tessvm-cover">
      <button id="tessvm-start" type="button" title="시작하기" aria-label="시작하기" disabled>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.6 3.1 12.9 8l-8.3 4.9Z"/></svg>
      </button>
    </div>
  </div>
</main>
<div id="tessvm-error"></div>
<aside id="debug-panel" aria-hidden="true"></aside>

<script>
// The panel is a module and loads late; errors before that wait here.
(function () {
  const pending = [];
  let sink = null;
  window.tessDebugSink = (receive) => {
    sink = receive;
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
    // Send it to the server too, so it shows in the terminal that started the run.
    fetch('/__log', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(item),
    }).catch(() => {});
  };
  // Called before the panel is up, so they start as no-ops.
  window.tessLayoutCanvas = () => {};
  window.tessHighlightBlock = () => {};
  window.tessRenderProjectDebug = () => {};
  window.tessPatchEnvironmentBlocks = () => {};
})();
</script>
<script type="module" src="${DEBUG_UI_PATH}"></script>
<script type="module">
import { boot } from '/vm/web/boot.ts';
import { makeVmRuntime } from '/vm/web/debug.ts';

const config = ${config};
const errorBox = document.getElementById('tessvm-error');
function showError(message) {
  errorBox.style.display = 'block';
  errorBox.textContent = message;
}
// 'ResizeObserver loop …' is not an exception: the browser is saying it could not
// deliver every notification this frame. Nothing breaks, so it stays in the console.
const benign = (message) => /^ResizeObserver loop/.test(message);
window.addEventListener('error', (event) => {
  if (benign(String(event.message))) { console.warn(event.message); return; }
  showError(String(event.message));
  window.tessReportError('실행 오류', event.error || new Error(event.message));
});
window.addEventListener('unhandledrejection', (event) => {
  showError(String(event.reason));
  window.tessReportError('처리되지 않은 Promise 거부', event.reason);
});

// A script that throws goes to the panel's error tab, with its block highlighted.
// The same error from the same block is reported once.
function reportVmErrors(handle, sourceMap) {
  const seen = new Set();
  handle.vm.onError = (error) => {
    const key = error.blockId + ':' + error.message;
    if (seen.has(key)) return;
    seen.add(key);
    const target = handle.vm.targetOf(error.targetId);
    const at = error.blockId && sourceMap[error.blockId];
    const where = at
      ? (at.file ? at.file + ':' : '') + at.line + ':' + at.column
      : error.blockId
        ? '블록 ' + error.blockId
        : '위치를 알 수 없음';
    const label = target ? target.name + ' — ' : '';
    window.tessReportError('실행 오류', new Error(label + error.message + ' (' + where + ')'));
    if (error.blockId) window.tessHighlightBlock(error.blockId);
  };
}

try {
  // Fetched once here, shared by the runner and the debug panel.
  const project = await (await fetch('/project.json')).json();
  const sourceMap = await fetch('/sourcemap.json').then((r) => r.json()).catch(() => ({}));
  window.tessSourceMap = sourceMap;
  window.tessRenderProjectDebug(project);

  const runButtonEarly = document.getElementById('run');
  const cover = document.getElementById('tessvm-cover');
  const coverStart = document.getElementById('tessvm-start');
  runButtonEarly.disabled = true;
  const handle = await boot({
    project,
    container: document.getElementById('stage'),
    quality: config.quality,
    fps: config.fps ?? undefined,
    showStats: config.showStats,
    autoStart: config.autoStart,
    boost: config.boost,
    svg: config.svg,
    stageWidth: config.stageWidth,
    stageHeight: config.stageHeight,
    // This server builds the wasm kernel and leaves it here; without one the
    // page still runs the kernel, in javascript.
    kernelUrl: config.kernel ? '/kernel.wasm' : null,
    intKernelUrl: config.kernel ? '/kernel-int.wasm' : null,
    // The run page serves the work off this machine, so there is nothing worth
    // holding it for: the start button is up as soon as the runner is built and
    // the files land while it waits to be pressed.
    waitForAssets: false,
  });
  // From here the debug panel sees tessvm through this adapter.
  window.tessRuntime = makeVmRuntime(handle);
  window.tessPatchEnvironmentBlocks();
  window.tessLayoutCanvas();
  reportVmErrors(handle, sourceMap);
  // One button carries both halves: it starts a stopped project, holds a running
  // one, and resumes a held one.
  const runButton = runButtonEarly;
  runButton.disabled = false;
  // Nothing runs until this is pressed, and nothing is waited for first — the
  // files come in behind the button (waitForAssets is off on this page).
  coverStart.disabled = false;
  coverStart.onclick = () => {
    handle.start();
    showRunState();
  };
  const RUN_LABEL = { stop: '시작', run: '일시정지', pause: '이어서 하기' };
  const showRunState = () => {
    const state = handle.vm.state;
    runButton.textContent = RUN_LABEL[state] || RUN_LABEL.stop;
    runButton.classList.toggle('primary', state !== 'run');
    cover.hidden = state !== 'stop';
  };
  runButton.onclick = () => {
    if (handle.vm.state === 'run') handle.pause(); else handle.start();
    showRunState();
  };
  document.getElementById('stop').onclick = () => {
    handle.stop();
    showRunState();
  };
  // The project can stop itself, so the label follows the vm rather than clicks.
  setInterval(showRunState, 100);
  showRunState();

  const quality = document.getElementById('quality');
  quality.value = String(config.quality);
  quality.onchange = () => {
    handle.renderer.setQuality(Number(quality.value));
    handle.relayout();
  };

  const widthField = document.getElementById('stage-w');
  const heightField = document.getElementById('stage-h');
  const showStage = () => {
    widthField.value = String(handle.stage.width);
    heightField.value = String(handle.stage.height);
  };
  showStage();
  document.getElementById('stage-apply').onclick = () => {
    handle.setStageSize(Number(widthField.value), Number(heightField.value));
    showStage();
  };
  document.getElementById('stage-reset').onclick = () => {
    handle.setStageSize(480, 270);
    showStage();
  };

  if (handle.vm.unknownBlocks.size) {
    console.warn('[tessvm] 아직 지원하지 않는 블록:', [...handle.vm.unknownBlocks.keys()].join(', '));
  }
} catch (error) {
  showError(error && error.stack ? error.stack : String(error));
}
${options.reload ? RELOAD_SCRIPT : ''}
</script>
</body>
</html>`;
}

const RELOAD_SCRIPT = `
new EventSource('/__reload').onmessage = () => location.reload();
`;

/**
 * A value put inside a `<script>`. Html escaping does not apply in there, and a
 * `</script` in a string would end the block, so those characters leave as
 * escapes instead.
 */
function jsValue(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}
