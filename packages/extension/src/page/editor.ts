/**
 * @fileoverview Page-world script for Entry's editor (/ws).
 *
 * Puts a "tessapi" button left of the toolbar's print button. The button
 * opens a small panel that installs, refreshes or removes the vanilla-compat
 * objects (see compat.ts) in the project that is open.
 */
import {
  bindingsOf, COMPAT_VERSION, compatNeedsRefresh, hasWork, installCompat, motherVersionOf,
  mothersOf, outdatedMothersOf, removeCompat, upgradeCompat, type CompatResult,
} from './compat.ts';

const BUTTON_ID = 'tessvm-compat-button';
const PANEL_ID = 'tessvm-compat-panel';
const STYLE_ID = 'tessvm-compat-style';

/** Pen-drawn `t`, the same face as the runner's swap button. */
const T_ICON =
  '<svg viewBox="0 0 34 34" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round">' +
  '<path d="M16.6 8.6 C 16.8 13.5, 16.5 19.5, 16.9 23.6 C 17.3 26, 19.6 26.6, 22 25.4"/>' +
  '<path d="M11.8 13.6 C 15 13.2, 18.4 13.3, 21.6 13.8"/></g></svg>';

const CSS = `
#${BUTTON_ID} {
  display: inline-block; vertical-align: top; position: relative; box-sizing: border-box;
  width: 32px; height: 32px; margin: 0 0 0 10px; padding: 0; border: 0; border-radius: 50%;
  background: #fff; color: #4f80ff; cursor: pointer;
}
#${BUTTON_ID} svg { width: 26px; height: 26px; margin: 3px; display: block; }
#${BUTTON_ID}:hover { color: #16b884; }
#${BUTTON_ID}[aria-expanded="true"] { box-shadow: 0 0 0 3px rgb(22 215 153 / 55%); }
#${BUTTON_ID}[data-updated="true"]::after,
#${BUTTON_ID}[data-pending="true"]::after {
  content: ""; position: absolute; top: 1px; right: 1px; width: 8px; height: 8px;
  border-radius: 50%; border: 1.5px solid #fff;
}
#${BUTTON_ID}[data-updated="true"]::after { background: #16d799; }
#${BUTTON_ID}[data-pending="true"]::after { background: #4f80ff; }
#${PANEL_ID} {
  position: fixed; z-index: 10001; width: 260px; box-sizing: border-box; padding: 14px 16px 12px;
  background: #fbfaf4; color: #1e2b24; border: 1.5px solid #1e2b24; border-radius: 6px 9px 7px 8px;
  box-shadow: 3px 4px 0 rgb(30 43 36 / 18%);
  font: 13px/1.5 "Noto Sans KR", system-ui, sans-serif; text-align: left;
}
#${PANEL_ID}[hidden] { display: none; }
#${PANEL_ID} h2 { margin: 0 0 6px; font-size: 14px; font-weight: 700; }
#${PANEL_ID} h2 mark { background: linear-gradient(transparent 58%, rgb(22 215 153 / 50%) 58%); color: inherit; padding: 0 2px; }
#${PANEL_ID} p { margin: 0 0 8px; color: #5e6b62; }
#${PANEL_ID} .status { color: #3e6b57; }
#${PANEL_ID} .status:empty { display: none; }
#${PANEL_ID} .status.is-error { color: #a63d1f; }
#${PANEL_ID} .row { display: flex; gap: 10px; justify-content: flex-end; align-items: center; }
#${PANEL_ID} button {
  appearance: none; font: inherit; cursor: pointer; border-radius: 999px; padding: 4px 14px;
}
#${PANEL_ID} .primary { background: #16d799; color: #10231c; border: 1.5px solid #10231c; font-weight: 700; }
#${PANEL_ID} .primary:active { transform: translateY(1px) rotate(-1deg); }
#${PANEL_ID} .quiet { background: none; border: 0; color: #a63d1f; text-decoration: underline wavy #b9bfae; padding: 4px 2px; }
#${PANEL_ID} .quiet[hidden] { display: none; }
#${PANEL_ID} button:disabled { cursor: not-allowed; opacity: 0.55; }
#${PANEL_ID} button[aria-busy="true"] { cursor: progress; opacity: 1; }
#${PANEL_ID} .primary[aria-busy="true"] { background: #d5d8d0; color: #5e6b62; border-color: #9aa396; transform: none; }
#${PANEL_ID} .primary[aria-busy="true"]::before {
  content: ""; display: inline-block; width: 10px; height: 10px; margin: 0 6px -1px 0;
  border: 2px solid #5e6b62; border-right-color: transparent; border-radius: 50%;
  animation: tessapi-spin 0.7s linear infinite;
}
#${PANEL_ID} .quiet[aria-busy="true"] { color: #8a9387; text-decoration: none; }
#${BUTTON_ID}[data-busy="true"] { cursor: progress; background: #d5d8d0; color: #8a9387; box-shadow: none; }
#${BUTTON_ID}[data-busy="true"]::before {
  content: ""; position: absolute; inset: -3px; border-radius: 50%;
  border: 2.5px solid #8a9387; border-right-color: transparent; border-bottom-color: transparent;
  animation: tessapi-spin 0.7s linear infinite;
}
@keyframes tessapi-spin { to { transform: rotate(360deg); } }
`;

type AnyEntry = any;
const entry = (): AnyEntry | null => {
  const E = (window as unknown as { Entry?: AnyEntry }).Entry;
  return E?.container?.objects_ && E.playground?.dataTable && E.variableContainer ? E : null;
};

/** The print button: a div whose hidden label reads `print`. */
function findPrint(): HTMLElement | null {
  for (const span of document.querySelectorAll('span')) {
    if (span.textContent?.trim() === 'print' && span.parentElement?.parentElement) return span.parentElement;
  }
  return null;
}

let panel: HTMLElement | null = null;
let autoNotice: CompatResult | null = null;
let autoBound = false;
const triedKeys = new Set<string>();
/** True from a panel action's click until its result has been shown for a moment. */
let busy = false;
/** Shortest time the busy state stays up, so it is seen. */
const BUSY_MIN_MS = 500;
/** Busy time kept after the action: clicks queued while the page was blocked arrive then. */
const BUSY_AFTER_MS = 400;

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.append(style);
}

function closePanel(): void {
  if (!panel) return;
  panel.hidden = true;
  document.getElementById(BUTTON_ID)?.setAttribute('aria-expanded', 'false');
}

function setStatus(text: string, error: boolean): void {
  const status = panel?.querySelector('.status');
  if (!status) return;
  status.textContent = text;
  status.classList.toggle('is-error', error);
}

function applyButtonState(button: HTMLElement | null): void {
  if (!button) return;
  if (autoNotice) {
    delete button.dataset.pending;
    button.dataset.updated = 'true';
    button.title = autoNotice.ok
      ? 'tessapi (자동 업데이트됨 · 저장 필요)'
      : 'tessapi (자동 업데이트 실패)';
    return;
  }
  delete button.dataset.updated;
  const E = entry();
  const pending = Boolean(E && !E.engine?.isState?.('run') && compatNeedsRefresh(E));
  if (pending) {
    button.dataset.pending = 'true';
    button.title = 'tessapi (새 항목 감지됨 · 눌러서 추가)';
  } else {
    delete button.dataset.pending;
    button.title = 'tessapi';
  }
}

/** Fills the panel for the project as it is now. */
function render(): void {
  if (!panel) return;
  const E = entry();
  const install = panel.querySelector<HTMLButtonElement>('.primary')!;
  const remove = panel.querySelector<HTMLButtonElement>('.quiet')!;
  setStatus('', false);
  if (!E) {
    install.disabled = true;
    remove.hidden = true;
    setStatus('엔트리 편집기를 찾지 못했습니다.', true);
    return;
  }
  const bindings = bindingsOf(E);
  const usable = hasWork(bindings);
  const installed = mothersOf(E).length > 0;
  const pending = installed && compatNeedsRefresh(E);
  install.disabled = !usable;
  install.textContent = installed ? (pending ? '추가하기' : '다시 넣기') : '넣기';
  remove.hidden = !installed;
  if (!usable) {
    setStatus('호환할 $ 변수가 없습니다.', false);
  } else if (pending) {
    setStatus('새로 추가된 항목이 있습니다.', false);
  }
  if (busy) {
    install.disabled = true;
    remove.disabled = true;
  } else {
    remove.disabled = false;
  }
  applyButtonState(document.getElementById(BUTTON_ID));
}

/** Shows or clears the working state on the panel buttons and the toolbar button. */
function showBusy(on: boolean, label?: HTMLButtonElement, text?: string): void {
  busy = on;
  const toolbar = document.getElementById(BUTTON_ID);
  if (toolbar) {
    if (on) toolbar.dataset.busy = 'true';
    else delete toolbar.dataset.busy;
  }
  if (!panel) return;
  for (const button of panel.querySelectorAll<HTMLButtonElement>('button')) {
    button.disabled = on;
    if (!on) button.removeAttribute('aria-busy');
  }
  if (on && label) {
    label.setAttribute('aria-busy', 'true');
    if (text) label.textContent = text;
    setStatus('', false);
  }
}

function buildPanel(): HTMLElement {
  const el = document.createElement('div');
  el.id = PANEL_ID;
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.innerHTML =
    `<h2><mark>tessapi</mark> v${COMPAT_VERSION}</h2>` +
    '<p class="status" aria-live="polite"></p>' +
    '<div class="row"><button type="button" class="quiet">빼기</button><button type="button" class="primary">넣기</button></div>';
  const run = (action: typeof installCompat, button: HTMLButtonElement, text: string) => {
    if (busy) return;
    const E = entry();
    if (!E) return;
    const started = performance.now();
    showBusy(true, button, text);
    // Two frames: the working state is painted before the synchronous install blocks the page.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      let result: CompatResult;
      try {
        result = action(E);
      } catch (error) {
        result = { ok: false, message: `실패했습니다 (${(error as Error).message}).` };
      }
      setTimeout(() => {
        showBusy(false);
        render();
        setStatus(result.message, !result.ok);
      }, Math.max(BUSY_AFTER_MS, BUSY_MIN_MS - (performance.now() - started)));
    }));
  };
  const primary = el.querySelector<HTMLButtonElement>('.primary')!;
  const quiet = el.querySelector<HTMLButtonElement>('.quiet')!;
  primary.addEventListener('click', () => run(installCompat, primary, '넣는 중'));
  quiet.addEventListener('click', () => run(removeCompat, quiet, '빼는 중'));
  // Keys typed into the panel stay out of the editor's shortcuts.
  el.addEventListener('keydown', (event) => event.stopPropagation());
  document.body.append(el);
  return el;
}

function togglePanel(button: HTMLElement): void {
  tryAutoUpgrade();
  panel ??= buildPanel();
  if (!panel.hidden) {
    closePanel();
    return;
  }
  const box = button.getBoundingClientRect();
  panel.style.top = `${Math.round(box.bottom + 8)}px`;
  panel.style.left = `${Math.round(Math.max(8, Math.min(box.left - 140, innerWidth - 328)))}px`;
  render();
  if (autoNotice) {
    setStatus(autoNotice.message, !autoNotice.ok);
    autoNotice = null;
    applyButtonState(button);
  }
  panel.hidden = false;
  button.setAttribute('aria-expanded', 'true');
}

/** Upgrades existing outdated compat mothers once per project load. */
function tryAutoUpgrade(): void {
  const E = entry();
  if (!E) return;
  if (!autoBound && typeof E.addEventListener === 'function') {
    autoBound = true;
    E.addEventListener('loadComplete', () => {
      triedKeys.clear();
      tryAutoUpgrade();
    });
  }
  if (busy || E.engine?.isState?.('run')) return;
  if (!E.scene?.getScenes?.()?.length || !E.scene?.selectedScene) return;
  const outdated = outdatedMothersOf(E);
  if (!outdated.length) {
    applyButtonState(document.getElementById(BUTTON_ID));
    return;
  }
  const key = outdated.map((o: AnyEntry) => `${o.id}:${motherVersionOf(o) ?? 'none'}`).sort().join('|');
  if (triedKeys.has(key)) return;
  triedKeys.add(key);
  const result = upgradeCompat(E);
  if (!result) return;
  autoNotice = result.ok
    ? { ...result, message: `v${COMPAT_VERSION}로 자동 업데이트했습니다. 저장해야 적용됩니다.` }
    : result;
  applyButtonState(document.getElementById(BUTTON_ID));
}

/** Puts the button back in front of the print button whenever the toolbar is rebuilt. */
function place(): void {
  const existing = document.getElementById(BUTTON_ID);
  const next = existing?.nextElementSibling;
  if (next && next.textContent?.trim() === 'print') return;
  const print = findPrint();
  if (!print) return;
  ensureStyle();
  const button = (existing as HTMLButtonElement | null) ?? document.createElement('button');
  if (!existing) {
    button.id = BUTTON_ID;
    button.type = 'button';
    button.title = 'tessapi';
    button.setAttribute('aria-label', 'tessapi');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = T_ICON;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      togglePanel(button);
    });
  }
  applyButtonState(button);
  print.before(button);
}

document.addEventListener('mousedown', (event) => {
  const target = event.target as Node;
  if (panel && !panel.hidden && !panel.contains(target) && !document.getElementById(BUTTON_ID)?.contains(target)) {
    closePanel();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closePanel();
});

let queued = false;
new MutationObserver(() => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    place();
    tryAutoUpgrade();
  });
}).observe(document.documentElement, { childList: true, subtree: true });
place();
tryAutoUpgrade();

