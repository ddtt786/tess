/**
 * @fileoverview The page side of `$TESSVM` and the names beside it.
 *
 * The clipboard, the cursor and the pointer are the viewer's, not the work's,
 * so every one of them is asked for before it is taken. The dialog stands over
 * the stage and carries the whole answer in the click on its button: the
 * browser only lets a page write to the clipboard or hold the pointer while it
 * is acting on something the viewer just did, and an answer that came back
 * through a promise is no longer that.
 *
 * What is asked, and how often:
 *
 * | name          | asked                                              |
 * | ------------- | -------------------------------------------------- |
 * | `$CLIPBOARD`  | every copy, and no more than one a second           |
 * | `$CURSOR`     | only for `none`, once for as long as the page lives |
 * | `$MOUSE_LOCK` | every time it is taken, once per run                |
 *
 * Pasting is not asked about: the viewer pasting *is* the answer, and nothing
 * is read from the clipboard until they do. It is told, though — a notice that
 * goes away on its own says the work took what was on the clipboard.
 */
import { stage } from '../runtime/model.ts';
import type { PixiRenderer } from '../render/renderer.ts';
import type { Vm } from '../runtime/engine.ts';

/** The shortest gap between two copies, in milliseconds. */
const COPY_INTERVAL = 1000;
/** How long the paste notice stands, in milliseconds. */
const NOTICE_TIME = 1800;
/** How much of the text to put in the dialog's own box. */
const DETAIL_LIMIT = 20_000;
/** Wheel units per notch, by `WheelEvent.deltaMode`: pixels, lines, pages. */
const WHEEL_UNITS = [100, 3, 1];
/** Controls of the page that read text of their own. */
const FIELD_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

export const EXTRAS_DIALOG_STYLE = `
/* The ask field is drawn to stage units because entry draws it inside its
   canvas. This is not one of those: it is the runner
   talking to the viewer, so it keeps ordinary pixel sizes at every stage size —
   scaled to a small embedded stage its buttons came out a few pixels tall.
   Every rule also outweighs the host page's own button reset.
   Hand-drawn look: paper card, pen icons, highlighter for the chosen and the checked. */
.tessvm-ask-permission {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: grid;
  place-items: center;
  padding: 16px;
  box-sizing: border-box;
  background: rgba(30, 43, 36, 0.36);
  backdrop-filter: blur(2px);
  font-family: 'Noto Sans KR', 'Nanum Gothic', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-size: 14px;
  line-height: normal;
  animation: tessvm-permit-in 0.18s steps(3, end);
}

.tessvm-ask-permission[hidden] { display: none !important; }

@keyframes tessvm-permit-in { from { opacity: 0; } to { opacity: 1; } }

.tessvm-ask-permission .tessvm-permit-card {
  width: min(100%, 380px);
  max-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 20px 22px 16px;
  box-sizing: border-box;
  background: #fbfaf4;
  color: #1e2b24;
  border: 0;
  border-radius: 24px 18px 26px 20px;
  box-shadow: 0 18px 40px rgba(30, 43, 36, 0.26);
  text-align: left;
  animation: tessvm-permit-rise 0.26s steps(4, end);
}

@keyframes tessvm-permit-rise {
  from { opacity: 0; transform: translateY(10px) rotate(-2deg); }
  to { opacity: 1; transform: none; }
}

/* A copy left standing for the way out; the real dialog is already closed. */
.tessvm-ask-permission.is-closing {
  pointer-events: none;
  animation: tessvm-permit-out 0.15s steps(3, end) forwards;
}

.tessvm-ask-permission.is-closing .tessvm-permit-card {
  animation: tessvm-permit-drop 0.15s steps(3, end) forwards;
}

@keyframes tessvm-permit-out { to { opacity: 0; } }

@keyframes tessvm-permit-drop {
  to { opacity: 0; transform: translateY(8px) rotate(1.5deg) scale(0.97); }
}

.tessvm-ask-permission .tessvm-permit-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.tessvm-ask-permission .tessvm-permit-icon {
  position: relative;
  flex: none;
  width: 40px;
  height: 40px;
}

.tessvm-ask-permission .tessvm-permit-icon svg {
  position: absolute;
  inset: 0;
  width: 40px;
  height: 40px;
  overflow: visible;
}

.tessvm-ask-permission .tessvm-permit-blob { fill: #16d799; opacity: 0.45; }

.tessvm-ask-permission .tessvm-permit-pen {
  fill: none;
  stroke: #1e2b24;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.tessvm-ask-permission h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.35;
  color: inherit;
}

.tessvm-ask-permission p {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: #5e6b62;
  white-space: pre-line;
}

.tessvm-ask-permission details {
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 0;
}

.tessvm-ask-permission summary {
  flex: none;
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 0;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.5;
  color: #5e6b62;
  cursor: pointer;
  user-select: none;
  list-style: none;
}

.tessvm-ask-permission summary::-webkit-details-marker { display: none; }

.tessvm-ask-permission summary svg {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.tessvm-ask-permission details[open] summary svg { transform: rotate(90deg); }
.tessvm-ask-permission summary:hover { color: #1e2b24; }

.tessvm-ask-permission pre {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 130px;
  margin: 8px 0 0;
  padding: 10px 12px;
  overflow: auto;
  overscroll-behavior: contain;
  border: 0;
  border-radius: 12px 9px 13px 10px;
  background: #f0eee4;
  color: #1e2b24;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.tessvm-ask-permission .tessvm-permit-buttons {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 2px;
}

/* The box that keeps the answer, at the far end of the button row. The native
   box stays for the keyboard and is drawn over by a pen square. */
.tessvm-ask-permission .tessvm-permit-keep {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  margin-right: auto;
  font-size: 13px;
  line-height: 1.4;
  color: #5e6b62;
  cursor: pointer;
  user-select: none;
}

.tessvm-ask-permission .tessvm-permit-keep[hidden] { display: none !important; }

.tessvm-ask-permission .tessvm-permit-keep input {
  position: absolute;
  left: 0;
  width: 20px;
  height: 20px;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.tessvm-ask-permission .tessvm-permit-box {
  flex: none;
  width: 20px;
  height: 20px;
  overflow: visible;
  pointer-events: none;
}

.tessvm-ask-permission .tessvm-permit-box .frame {
  fill: #fbfaf4;
  stroke: #1e2b24;
  stroke-width: 1.8;
  stroke-linejoin: round;
}

.tessvm-ask-permission .tessvm-permit-box .fill { fill: #16d799; opacity: 0; }

.tessvm-ask-permission .tessvm-permit-box .mark {
  fill: none;
  stroke: #1e2b24;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 100;
  stroke-dashoffset: 100;
}

.tessvm-ask-permission .tessvm-permit-keep input:checked + .tessvm-permit-box .fill { opacity: 0.5; }

.tessvm-ask-permission .tessvm-permit-keep input:checked + .tessvm-permit-box .mark {
  stroke-dashoffset: 0;
  animation: tessvm-permit-tick 0.36s steps(6, end);
}

@keyframes tessvm-permit-tick { from { stroke-dashoffset: 100; } to { stroke-dashoffset: 0; } }

.tessvm-ask-permission .tessvm-permit-keep input:focus-visible + .tessvm-permit-box {
  outline: 2px solid #3e6b57;
  outline-offset: 2px;
  border-radius: 4px;
}

.tessvm-ask-permission button {
  position: relative;
  min-width: 60px;
  min-height: 40px;
  margin: 0;
  padding: 9px 16px;
  box-sizing: border-box;
  font-family: inherit;
  font-size: 14px;
  font-weight: 800;
  line-height: 1.4;
  border: 0;
  cursor: pointer;
  transition: transform 0.1s;
}

.tessvm-ask-permission .tessvm-permit-deny {
  min-width: 0;
  padding: 9px 8px;
  background: none;
  color: #1e2b24;
  font-weight: 700;
}

.tessvm-ask-permission .tessvm-permit-deny svg {
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 7px;
  width: calc(100% - 8px);
  height: 8px;
  overflow: visible;
  fill: none;
  stroke: #b9bfae;
  stroke-width: 2;
  stroke-linecap: round;
  transition: stroke 0.15s, stroke-width 0.15s;
}

.tessvm-ask-permission .tessvm-permit-deny:hover svg { stroke: #1e2b24; stroke-width: 2.6; }
.tessvm-ask-permission .tessvm-permit-deny:active { transform: scale(0.95) rotate(2deg); }

.tessvm-ask-permission .tessvm-permit-allow {
  min-width: 84px;
  padding: 9px 20px;
  border-radius: 16px 20px 14px 22px / 20px 14px 22px 16px;
  background: #16d799;
  color: #10231c;
}

.tessvm-ask-permission .tessvm-permit-allow:active { transform: scale(0.95) rotate(-2deg); }

.tessvm-ask-permission button:focus-visible {
  outline: 2px solid #3e6b57;
  outline-offset: 2px;
}

/* The line that says what the work took: a paper slip that drops in over the
   stage without taking the pointer and fades out on its own. */
.tessvm-notice {
  position: absolute;
  left: 50%;
  top: 14px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: calc(100% - 24px);
  padding: 7px 14px 7px 10px;
  box-sizing: border-box;
  background: #fbfaf4;
  color: #1e2b24;
  border-radius: 14px 18px 13px 17px;
  box-shadow: 0 6px 18px rgba(30, 43, 36, 0.2);
  font-family: 'Noto Sans KR', 'Nanum Gothic', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  transform: translateX(-50%) rotate(-1deg);
  animation: tessvm-notice-fade ${NOTICE_TIME}ms ease-out forwards;
}

.tessvm-notice::before {
  content: '';
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #16d799 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M5 12.5 C 7 14, 8.6 15.6, 10 17.6 C 12.6 12.8, 15.4 9, 19.4 5.8' fill='none' stroke='%231e2b24' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center / 100% no-repeat;
}

.tessvm-notice[hidden] { display: none !important; }

/* Stands over the stage for as long as the microphone is open. */
.tessvm-mic {
  position: absolute;
  right: 10px;
  top: 10px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px 4px 8px;
  background: #fbfaf4;
  color: #1e2b24;
  border-radius: 12px 14px 11px 13px;
  box-shadow: 0 4px 12px rgba(30, 43, 36, 0.2);
  font-family: 'Noto Sans KR', 'Nanum Gothic', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.4;
  pointer-events: none;
}

.tessvm-mic::before {
  content: '';
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #8222ff;
}

.tessvm-mic.is-listening::before {
  background: #e5484d;
  animation: tessvm-mic-pulse 1s ease-in-out infinite;
}

.tessvm-mic[hidden] { display: none !important; }

@keyframes tessvm-mic-pulse {
  50% { opacity: 0.35; }
}

@keyframes tessvm-notice-fade {
  from { opacity: 0; transform: translate(-50%, -10px) rotate(-3deg); }
  12%, 75% { opacity: 1; transform: translate(-50%, 0) rotate(-1deg); }
  to { opacity: 0; transform: translate(-50%, 0) rotate(-1deg); }
}

@media (prefers-reduced-motion: reduce) {
  .tessvm-ask-permission,
  .tessvm-ask-permission .tessvm-permit-card,
  .tessvm-ask-permission .tessvm-permit-keep input:checked + .tessvm-permit-box .mark,
  .tessvm-notice {
    animation: none;
  }

  .tessvm-ask-permission.is-closing { display: none; }
}
`;

/** Pen drawings for the dialog head, in a 24-unit box. */
const PERMIT_ICONS = {
  copy: 'M7 5.5 C 5.6 5.6, 5 6.3, 5 7.6 C 5 12, 5 16, 5.2 19.6 C 5.4 20.6, 6 21, 7 21 C 10.5 21.2, 13.5 21.2, 17 21 C 18.2 20.9, 18.8 20.3, 18.9 19.2 C 19 15.5, 19 11, 18.9 7.5 C 18.8 6.2, 18.2 5.6, 17 5.5 M9 4 C 10.8 3.8, 13.2 3.8, 15 4 C 15.3 5, 15.3 6, 15 7 C 13 7.2, 11 7.2, 9 7 C 8.8 6, 8.8 5, 9 4 Z M8.6 11.5 C 11 11.3, 13 11.4, 15.4 11.5 M8.6 15 C 10 14.9, 11.6 15, 13.2 15.1',
  hide: 'M6 3.8 L6.2 17 L9.6 13.9 L12 19.2 L14.2 18.2 L11.9 13 L16.4 12.8 Z M3.4 20.8 C 9 15, 14.5 9, 20.6 3.2',
  mic: 'M12 3.4 C 10.2 3.4, 9 4.6, 9 6.4 C 9 8.4, 9 10.4, 9 12.2 C 9 14, 10.2 15.2, 12 15.2 C 13.8 15.2, 15 14, 15 12.2 C 15 10.4, 15 8.4, 15 6.4 C 15 4.6, 13.8 3.4, 12 3.4 Z M5.8 11.4 C 6 15.2, 8.6 17.8, 12 17.9 C 15.4 17.8, 18 15.2, 18.2 11.4 M12 18 C 12 19, 12 20, 12 20.8 M8.6 20.9 C 10.8 20.8, 13.2 20.8, 15.4 20.9',
  lock: 'M4 4.2 C 9 3.8, 15 4, 20 4.1 C 20.3 9, 20.2 15, 20 19.9 C 15 20.3, 9 20.2, 4.1 20 C 3.8 15, 3.9 9, 4 4.2 Z M9.2 8 L9.3 16 L11.3 14.1 L12.7 17.2 L14.1 16.5 L12.7 13.5 L15.4 13.4 Z',
};
const SVG_NS = 'http://www.w3.org/2000/svg';
/** How long the closing copy of the dialog stays, matching its CSS animation. */
const CLOSE_TIME = 150;

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

interface Request {
  icon: keyof typeof PERMIT_ICONS;
  title: string;
  body: string;
  /** Shown folded away, in a box of its own. Left out, there is no box. */
  detail?: string;
  confirm: string;
  /** Label for the box that keeps the answer. Left out, there is no box. */
  remember?: string;
  /** Run inside the click on the button, so the browser still counts it. */
  answer(allowed: boolean, remember: boolean): void;
}

interface Dialog {
  /** False when one already stands — the answer is never asked for twice at once. */
  ask(request: Request): boolean;
  readonly open: boolean;
  dispose(): void;
}

/** The dialog itself. One element, reused for every question. */
function makeDialog(parent: HTMLElement): Dialog {
  const root = document.createElement('div');
  root.className = 'tessvm-ask-permission';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const card = document.createElement('div');
  card.className = 'tessvm-permit-card';
  const head = document.createElement('div');
  head.className = 'tessvm-permit-head';
  const iconBox = document.createElement('span');
  iconBox.className = 'tessvm-permit-icon';
  const blob = svgEl('svg', { viewBox: '0 0 40 40', 'aria-hidden': 'true' });
  blob.append(svgEl('path', {
    class: 'tessvm-permit-blob',
    d: 'M20 4 C 30 3.5, 37 10, 36.5 20 C 36 30, 29 36.5, 19.5 36 C 10 35.6, 3.6 29, 4 19.5 C 4.4 10, 10.5 4.4, 20 4 Z',
  }));
  const penSvg = svgEl('svg', { viewBox: '-3.5 -3.5 31 31', 'aria-hidden': 'true' });
  const pen = svgEl('path', { class: 'tessvm-permit-pen' });
  penSvg.append(pen);
  iconBox.append(blob, penSvg);
  const heading = document.createElement('h2');
  head.append(iconBox, heading);
  const body = document.createElement('p');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const chevron = svgEl('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' });
  chevron.append(svgEl('path', { d: 'M4 2 C 5.6 3.4, 7 4.8, 8.4 6 C 7 7.2, 5.6 8.6, 4 10' }));
  summary.append(chevron, '내용 보기');
  const content = document.createElement('pre');
  details.append(summary, content);
  const buttons = document.createElement('div');
  buttons.className = 'tessvm-permit-buttons';
  const keep = document.createElement('label');
  keep.className = 'tessvm-permit-keep';
  const keepBox = document.createElement('input');
  keepBox.type = 'checkbox';
  const keepText = document.createElement('span');
  const box = svgEl('svg', { class: 'tessvm-permit-box', viewBox: '0 0 20 20', 'aria-hidden': 'true' });
  box.append(
    svgEl('path', { class: 'frame', d: 'M4 4.5 C 8 4, 12 4.2, 16 4.3 C 16.3 8, 16.2 12, 16 16 C 12 16.4, 8 16.3, 4.2 16 C 3.8 12, 3.9 8, 4 4.5 Z' }),
    svgEl('path', { class: 'fill', d: 'M4 4.5 C 8 4, 12 4.2, 16 4.3 C 16.3 8, 16.2 12, 16 16 C 12 16.4, 8 16.3, 4.2 16 C 3.8 12, 3.9 8, 4 4.5 Z' }),
    svgEl('path', { class: 'mark', pathLength: '100', d: 'M6.4 10.2 C 7.5 11.2, 8.4 12.3, 9.2 13.6 C 11 10.4, 13.8 7, 18.6 2.8' }),
  );
  keep.append(keepBox, box, keepText);
  const deny = document.createElement('button');
  deny.type = 'button';
  deny.className = 'tessvm-permit-deny';
  const underline = svgEl('svg', { viewBox: '0 0 100 8', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  underline.append(svgEl('path', { d: 'M1 5 C 20 2, 35 7, 52 4 S 82 2, 99 5', 'vector-effect': 'non-scaling-stroke' }));
  deny.append('취소', underline);
  const allow = document.createElement('button');
  allow.type = 'button';
  allow.className = 'tessvm-permit-allow';
  card.append(head, body, details, buttons);
  buttons.append(keep, deny, allow);
  root.appendChild(card);
  parent.appendChild(root);
  // Presses on the dialog are not stage clicks; releases still pass so a held press can end.
  for (const type of ['pointerdown', 'mousedown', 'pointermove', 'click', 'wheel']) {
    root.addEventListener(type, (event) => event.stopPropagation());
  }

  let pending: Request | null = null;

  let leaving: HTMLElement | null = null;
  const close = (allowed: boolean) => {
    const request = pending;
    pending = null;
    // The dialog closes at once; a still copy of it plays the way out.
    leaving?.remove();
    const ghost = root.cloneNode(true) as HTMLElement;
    ghost.classList.add('is-closing');
    ghost.removeAttribute('role');
    ghost.setAttribute('aria-hidden', 'true');
    root.after(ghost);
    leaving = ghost;
    window.setTimeout(() => {
      ghost.remove();
      if (leaving === ghost) leaving = null;
    }, CLOSE_TIME);
    root.hidden = true;
    content.textContent = '';
    request?.answer(allowed, keepBox.checked);
  };
  allow.addEventListener('click', () => close(true));
  deny.addEventListener('click', () => close(false));
  // The keys are the dialog's while it stands: the work reads them off the
  // window, and one that got through here would reach it as a press.
  card.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      close(false);
    }
  });

  return {
    get open() {
      return pending !== null;
    },
    ask(request) {
      if (pending) {
        return false;
      }
      pending = request;
      pen.setAttribute('d', PERMIT_ICONS[request.icon]);
      heading.textContent = request.title;
      body.textContent = request.body;
      allow.textContent = request.confirm;
      const remember = request.remember ?? '';
      keep.hidden = remember === '';
      keepText.textContent = remember;
      keepBox.checked = false;
      const detail = request.detail ?? '';
      details.hidden = detail === '';
      details.open = false;
      // A work can hold a novel in one variable; the whole of it is copied,
      // only the look at it is cut short.
      content.textContent =
        detail.length > DETAIL_LIMIT
          ? `${detail.slice(0, DETAIL_LIMIT)}\n… ${detail.length - DETAIL_LIMIT}자 더`
          : detail;
      root.hidden = false;
      allow.focus({ preventScroll: true });
      return true;
    },
    dispose() {
      pending = null;
      leaving?.remove();
      root.remove();
    },
  };
}

interface Notice {
  /** Shows the line and starts its fade over again. */
  show(text: string): void;
  dispose(): void;
}

/** The notice itself. One element, reused for every line. */
function makeNotice(parent: HTMLElement): Notice {
  const root = document.createElement('div');
  root.className = 'tessvm-notice';
  root.hidden = true;
  root.setAttribute('role', 'status');
  parent.appendChild(root);

  let timer = 0;

  return {
    show(text) {
      root.textContent = text;
      // Hiding it first restarts the fade on a notice that is still standing.
      root.hidden = true;
      void root.offsetWidth;
      root.hidden = false;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        root.hidden = true;
      }, NOTICE_TIME);
    },
    dispose() {
      clearTimeout(timer);
      root.remove();
    },
  };
}

export interface ExtrasBinding {
  /** Cursor the work asked for, `''` when it has asked for none. */
  cursor(): string;
  /** Asks the viewer before the work may use the microphone. */
  askMicrophone(): Promise<boolean>;
  dispose(): void;
}

/**
 * Hands the vm's extras a page to act on and listens for what the viewer does.
 *
 * `frame` is where the dialog goes — the box the canvas is in, so it scales
 * with the stage; `view` is what the wheel and the pointer are read from.
 */
export function bindExtras(
  vm: Vm,
  renderer: PixiRenderer,
  frame: HTMLElement,
  view: HTMLElement,
  cleanups: Array<() => void>,
): ExtrasBinding {
  const extras = vm.extras;
  const dialog = makeDialog(frame);
  const notice = makeNotice(frame);
  const on = <T extends EventTarget>(
    target: T,
    type: string,
    handler: EventListener,
    options?: AddEventListenerOptions,
  ) => {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  };

  /** What the work last asked the cursor to be, already checked against the keywords. */
  let wanted = '';
  /** The answer for `none`, once it has been given. Kept for the life of the page. */
  let hideAllowed: boolean | null = null;
  /** Set while the run has been allowed to hold the pointer. */
  let lockAllowed = false;
  /** Answers the viewer asked not to be asked for again. They last the page's life. */
  let copyAlways: boolean | null = null;
  let lockAlways: boolean | null = null;
  let lastCopy = 0;

  /** Puts the text on the clipboard. The browser only allows it inside a gesture. */
  const write = (text: string): Promise<void> =>
    navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'));

  const askCopy = (text: string) =>
    dialog.ask({
      icon: 'copy',
      title: '클립보드 복사',
      body: '작품이 클립보드에 내용을 복사하려고 합니다.',
      detail: text,
      confirm: '복사',
      remember: '다시 묻지 않기',
      answer: (allowed, remember) => {
        if (remember) {
          copyAlways = allowed;
        }
        if (allowed) {
          void write(text).catch(() => undefined);
        }
      },
    });

  extras.host = {
    copy(text) {
      const now = performance.now();
      if (text === '' || copyAlways === false || now - lastCopy < COPY_INTERVAL) {
        return;
      }
      lastCopy = now;
      if (copyAlways) {
        // The answer is in; the write is tried straight away and the viewer is
        // asked again only where the browser refuses it outside a gesture.
        void write(text).then(
          () => notice.show('작품이 클립보드에 복사했습니다.'),
          () => askCopy(text),
        );
        return;
      }
      if (!dialog.open) {
        askCopy(text);
      }
    },

    cursor(value) {
      if (value !== 'none') {
        wanted = value;
        return;
      }
      if (hideAllowed !== null) {
        wanted = hideAllowed ? 'none' : '';
        return;
      }
      dialog.ask({
        icon: 'hide',
        title: '마우스 포인터 감추기',
        body: '작품이 무대 위에서 마우스 포인터를 감추려고 합니다.\n포인터는 무대 밖으로 나가면 다시 보입니다.',
        confirm: '감추기',
        answer: (allowed) => {
          hideAllowed = allowed;
          wanted = allowed ? 'none' : '';
        },
      });
    },

    lock(on) {
      if (!on) {
        if (document.pointerLockElement === view) {
          document.exitPointerLock();
        }
        return;
      }
      if (document.pointerLockElement === view) {
        return;
      }
      if (lockAllowed || lockAlways) {
        request();
        return;
      }
      if (lockAlways === false) {
        extras.lockChanged(false);
        return;
      }
      // A question already standing is left to be answered; the work asking
      // again next frame finds it there.
      dialog.ask({
        icon: 'lock',
        title: '마우스 잠금',
        body: '작품이 마우스 포인터를 무대 안에 가두려고 합니다.\nEsc 키를 누르면 언제든 빠져나올 수 있습니다.',
        confirm: '허용',
        remember: '다시 묻지 않기',
        answer: (allowed, remember) => {
          if (remember) {
            lockAlways = allowed;
          }
          lockAllowed = allowed;
          if (allowed) {
            request();
          } else {
            extras.lockChanged(false);
          }
        },
      });
    },

    release() {
      wanted = '';
      lockAllowed = false;
      if (document.pointerLockElement === view) {
        document.exitPointerLock();
      }
    },
  };

  /** A refused lock is not an error to report — the work is told it has none. */
  const request = () => {
    const result = view.requestPointerLock() as unknown as Promise<void> | undefined;
    void result?.catch?.(() => extras.lockChanged(false));
  };

  /** A control of the page's own that reads text: its paste is its own. */
  const field = (node: Element | null): boolean =>
    node !== null &&
    (FIELD_TAGS.has(node.tagName) || (node as HTMLElement).isContentEditable === true);

  /**
   * Whether a paste was meant for the work. The listener is on the window
   * because the player is not an input and never gets the event itself, and the
   * page around it — a comment box on playentry.org — has pastes of its own.
   *
   * Only such a box keeps its paste. Anything else the page holds focus on —
   * the button that started the work, a link, nothing at all — leaves it to the
   * work, which is what a viewer pressing ctrl+v over the stage means.
   */
  const ours = (target: EventTarget | null): boolean => {
    if (target instanceof Node && view.contains(target)) {
      return true;
    }
    const active = document.activeElement;
    return !active || view.contains(active) || !field(active);
  };

  /** Whether the paste went into the answer field, which shows the text itself. */
  const intoAnswer = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest('.tessvm-ask') !== null;

  // Pasting is the viewer's own doing, so it is never held back — no gap
  // between two of them, and a question standing over the stage does not stop
  // one. The listener catches the event on its way down so a page that handles
  // pastes of its own cannot take it first.
  on(
    window,
    'paste',
    (raw) => {
      const event = raw as ClipboardEvent;
      if (!extras.uses.clipboard || vm.state !== 'run' || !ours(event.target)) {
        return;
      }
      const text = event.clipboardData?.getData('text/plain');
      if (text) {
        extras.pasted(text);
        // The answer field shows the pasted text itself; a paste at the stage
        // leaves nothing to see, so that one is told.
        if (!intoAnswer(event.target)) {
          notice.show('작품이 클립보드를 읽었습니다.');
        }
      }
    },
    { capture: true },
  );

  on(
    view,
    'wheel',
    (raw) => {
      if (!extras.uses.scroll || vm.state !== 'run') {
        return;
      }
      const event = raw as WheelEvent;
      const unit = WHEEL_UNITS[event.deltaMode] ?? WHEEL_UNITS[0]!;
      // The stage counts y upwards and the wheel counts it down.
      extras.scrolled(event.deltaX / unit, -event.deltaY / unit);
      // The work is reading the wheel, so the page does not also scroll under it.
      event.preventDefault();
    },
    { passive: false },
  );

  let buttonsHeld = false;
  const readButtons = (event: MouseEvent) => {
    if (!extras.uses.mouseButtons) return;
    buttonsHeld = event.buttons !== 0;
    extras.buttonsChanged(event.buttons);
  };
  const clearButtons = () => {
    buttonsHeld = false;
    extras.buttonsChanged(0);
  };
  // Mouse events report each button change, including chorded presses.
  on(view, 'mousedown', raw => readButtons(raw as MouseEvent));
  on(view, 'mousemove', raw => readButtons(raw as MouseEvent));
  on(window, 'mouseup', raw => {
    if (buttonsHeld) readButtons(raw as MouseEvent);
  });
  on(window, 'blur', clearButtons);
  on(view, 'pointercancel', clearButtons);
  cleanups.push(clearButtons);

  on(document, 'pointerlockchange', () => {
    extras.lockChanged(document.pointerLockElement === view);
  });
  on(document, 'pointerlockerror', () => extras.lockChanged(false));
  on(document, 'mousemove', (raw) => {
    if (document.pointerLockElement !== view) {
      return;
    }
    const event = raw as MouseEvent;
    const rect = renderer.canvasRect();
    // Movement is given in css pixels; the work counts in stage units, and the
    // stage counts y upwards.
    const perX = rect.width ? stage.width / rect.width : 1;
    const perY = rect.height ? stage.height / rect.height : 1;
    extras.moved(event.movementX * perX, -event.movementY * perY);
  });

  /** Resolves once the dialog is free and the viewer has answered. */
  const askMicrophone = (): Promise<boolean> =>
    new Promise((resolve) => {
      const attempt = () => {
        if (disposed) {
          resolve(false);
          return;
        }
        const asked = dialog.ask({
          icon: 'mic',
          title: '마이크 사용',
          body: '작품이 마이크를 통해 소리를 입력받으려고 합니다.\n소리 데이터가 엔트리 서버로 전송될 수 있습니다.',
          confirm: '허용',
          answer: (allowed) => resolve(allowed),
        });
        if (!asked) window.setTimeout(attempt, 200);
      };
      attempt();
    });
  let disposed = false;

  return {
    cursor: () => wanted,
    askMicrophone,
    dispose: () => {
      disposed = true;
      extras.host = null;
      dialog.dispose();
      notice.dispose();
    },
  };
}
