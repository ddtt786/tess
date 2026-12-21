/**
 * @fileoverview Page-world script for Entry's editor (/ws).
 *
 * Puts a "tessvm 호환" button left of the toolbar's print button. The button
 * opens a small panel that installs, refreshes or removes the vanilla-compat
 * objects (see compat.ts) in the project that is open.
 */
import {
  bindingsOf, COMPAT_VERSION, describe, hasWork, installCompat, motherVersionOf, mothersOf,
  outdatedMothersOf, removeCompat, upgradeCompat, type CompatResult,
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
#${BUTTON_ID}[data-updated="true"]::after {
  content: ""; position: absolute; top: 1px; right: 1px; width: 8px; height: 8px;
  border-radius: 50%; background: #16d799; border: 1.5px solid #fff;
}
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

/** Fills the panel for the project as it is now. */
function render(): void {
  if (!panel) return;
  const E = entry();
  const names = panel.querySelector('.names')!;
  const install = panel.querySelector<HTMLButtonElement>('.primary')!;
  const remove = panel.querySelector<HTMLButtonElement>('.quiet')!;
  setStatus('', false);
  if (!E) {
    names.textContent = '';
    install.disabled = true;
    remove.hidden = true;
    setStatus('엔트리 편집기를 찾지 못했습니다.', true);
    return;
  }
  const bindings = bindingsOf(E);
  const label = (id: string) => E.variableContainer.getVariable(id)?.name_ ?? id;
  const found = describe(bindings, label);
  names.textContent = found.length ? found.join(' · ') : '호환할 $ 변수가 없습니다.';
  const installed = mothersOf(E).length > 0;
  install.disabled = !hasWork(bindings);
  install.textContent = installed ? '다시 넣기' : '넣기';
  remove.hidden = !installed;
}

function buildPanel(): HTMLElement {
  const el = document.createElement('div');
  el.id = PANEL_ID;
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.innerHTML =
    `<h2><mark>tessvm 호환</mark> v${COMPAT_VERSION}</h2>` +
    '<p class="names"></p><p class="status" aria-live="polite"></p>' +
    '<div class="row"><button type="button" class="quiet">빼기</button><button type="button" class="primary">넣기</button></div>';
  const run = (action: typeof installCompat) => {
    const E = entry();
    if (!E) return;
    const result = action(E);
    render();
    setStatus(result.message, !result.ok);
  };
  el.querySelector('.primary')!.addEventListener('click', () => run(installCompat));
  el.querySelector('.quiet')!.addEventListener('click', () => run(removeCompat));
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
    delete button.dataset.updated;
    button.title = 'tessvm 호환';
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
  if (E.engine?.isState?.('run')) return;
  if (!E.scene?.getScenes?.()?.length || !E.scene?.selectedScene) return;
  const outdated = outdatedMothersOf(E);
  if (!outdated.length) return;
  const key = outdated.map((o: AnyEntry) => `${o.id}:${motherVersionOf(o) ?? 'none'}`).sort().join('|');
  if (triedKeys.has(key)) return;
  triedKeys.add(key);
  const result = upgradeCompat(E);
  if (!result) return;
  autoNotice = result.ok
    ? { ...result, message: `v${COMPAT_VERSION}로 자동 업데이트했습니다. 저장해야 남습니다.` }
    : result;
  const button = document.getElementById(BUTTON_ID);
  if (button) {
    button.dataset.updated = 'true';
    button.title = result.ok ? 'tessvm 호환 (자동 업데이트됨 · 저장 필요)' : 'tessvm 호환 (자동 업데이트 실패)';
  }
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
    button.title = autoNotice
      ? (autoNotice.ok ? 'tessvm 호환 (자동 업데이트됨 · 저장 필요)' : 'tessvm 호환 (자동 업데이트 실패)')
      : 'tessvm 호환';
    if (autoNotice) button.dataset.updated = 'true';
    button.setAttribute('aria-label', 'tessvm 호환');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = T_ICON;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      togglePanel(button);
    });
  }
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

