/**
 * @fileoverview The tessvm runner that takes the entry player's place.
 *
 * The stage sits on top and entry's control bar underneath: stop and pause on
 * the left, the pointer position in the middle, the boost flag and full screen
 * on the right. A work that has not started yet shows its thumbnail, and a work
 * that an error brought down goes back to that screen with the message written
 * along the bottom.
 */
import { boot, type TessVmHandle } from "../../../tessvm/src/web/boot.ts";
import { ASK_FIELD_STYLE } from "../../../tessvm/src/web/ask-style.ts";
import { CHART_WINDOW_STYLE } from "../../../tessvm/src/web/chart-view.ts";
import { EXTRAS_DIALOG_STYLE } from "../../../tessvm/src/web/extras.ts";
import { fetchWork, thumbUrl } from "./entry-project.ts";
import { bridgeSaveStore } from "./save-bridge.ts";
import { CloudClient } from "./cloud.ts";

import { pairStoredVariables, toTessProject } from "./tess-project.ts";
import { hideLikeOverlays, skipLikePrompts } from "./like-prompt.ts";
import { signedInUser } from "./signed-in.ts";
import { bridgedCalls, mountEntryBridge, pairFunctions, type EntryBridge, type WorkShape } from "./entry-bridge.ts";

/** A work holding this variable starts on entry's own runner. */
const VANILLA_VARIABLE = "$VANILLA";

/** A pen-drawn five-petal flower in a 34-unit box, the face of the vanilla button. */
const FLOWER_ICON =
  '<svg viewBox="0 0 34 34" aria-hidden="true"><g class="tessvm-swap-petals">' +
  [0, 72, 144, 216, 288]
    .map((turn) => `<path transform="rotate(${turn} 17 17)" d="M17 16.4 C 13.6 13.2, 13.9 8.2, 17 6.4 C 20.1 8.2, 20.4 13.2, 17 16.4 Z"/>`)
    .join("") +
  '</g><circle class="tessvm-swap-heart" cx="17" cy="17" r="3.1"/></svg>';

/** Pen-drawn control icons in a 24-unit box. */
const pen = (d: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" class="pen"><path d="${d}"/></svg>`;
const ICONS = {
  stop: pen("M6.6 6.8 C 10.5 6.3, 14 6.5, 17.4 6.6 C 17.7 10.5, 17.5 14, 17.4 17.4 C 13.5 17.8, 10 17.6, 6.7 17.4 C 6.4 13.5, 6.5 10, 6.6 6.8 Z"),
  pause: pen("M9 5.6 C 9.2 10, 8.8 14, 9 18.4 M15.2 5.4 C 15 10, 15.3 14, 15 18.6"),
  play: pen("M7.5 5.5 C 7.6 10, 7.4 14, 7.6 18.6 C 11 16.6, 15 14.4, 18.6 12.1 C 15 9.8, 11 7.6, 7.5 5.5 Z"),
  prev: pen("M6.5 5.5 C 6.6 10, 6.4 14, 6.5 18.5 M18 6 C 15 8, 12 10, 9.6 12 C 12 14, 15 16, 18 18"),
  next: pen("M17.5 5.5 C 17.4 10, 17.6 14, 17.5 18.5 M6 6 C 9 8, 12 10, 14.4 12 C 12 14, 9 16, 6 18"),
  enterFull: pen(
    "M4.3 9.2 C 4.2 7.5, 4.3 6, 4.5 4.6 C 6 4.3, 7.5 4.3, 9.2 4.4 M14.8 4.4 C 16.5 4.3, 18 4.3, 19.5 4.6 " +
      "C 19.7 6, 19.7 7.5, 19.6 9.2 M19.6 14.8 C 19.7 16.5, 19.7 18, 19.4 19.5 C 18 19.7, 16.5 19.7, 14.8 19.6 " +
      "M9.2 19.6 C 7.5 19.7, 6 19.7, 4.6 19.4 C 4.3 18, 4.3 16.5, 4.4 14.8",
  ),
  exitFull: pen(
    "M9.2 4.4 C 9.3 6, 9.3 7.6, 9.1 9.1 C 7.6 9.3, 6 9.3, 4.4 9.2 M19.6 9.2 C 18 9.3, 16.4 9.3, 14.9 9.1 " +
      "C 14.7 7.6, 14.7 6, 14.8 4.4 M14.8 19.6 C 14.7 18, 14.7 16.4, 14.9 14.9 C 16.4 14.7, 18 14.7, 19.6 14.8 " +
      "M4.4 14.8 C 6 14.7, 7.6 14.7, 9.1 14.9 C 9.3 16.4, 9.3 18, 9.2 19.6",
  ),
};

/** The start button: a paper disc, a boiling pen ring and a hand-drawn play mark. */
const START_ICON =
  '<svg viewBox="0 0 120 120" aria-hidden="true">' +
  '<path class="tessvm-start-disc" d="M60 9 C 89 9, 110 31, 110 60 C 110 89, 89 111, 60 111 C 31 111, 10 89, 10 60 C 10 31, 31 9, 60 9 Z"/>' +
  '<g class="tessvm-boil">' +
  '<path d="M58 8 C 90 6, 112 30, 110 62 C 108 94, 84 114, 56 112 C 26 110, 6 86, 8 58 C 10 30, 32 10, 66 11"/>' +
  '<path d="M62 9 C 93 9, 111 33, 109 60 C 107 92, 86 112, 58 111 C 28 111, 8 88, 9 60 C 9 31, 30 11, 60 10 C 64 10, 67 11, 69 12"/>' +
  '<path d="M55 10 C 87 7, 110 28, 111 59 C 112 90, 89 112, 59 113 C 29 113, 7 90, 7 61 C 7 32, 28 9, 58 9 C 61 9, 64 9, 67 10"/>' +
  '<path d="M64 8 C 94 10, 113 35, 110 63 C 107 95, 82 113, 55 111 C 25 108, 8 84, 9 57 C 11 29, 34 9, 62 10"/>' +
  '</g>' +
  '<path class="tessvm-start-hl" transform="translate(3 3)" d="M50 40 C 50 52, 49.5 68, 50 82 C 61 76, 74 68, 86 61 C 74 54, 61 46, 50 40 Z"/>' +
  '<path class="tessvm-start-play" d="M48 38 C 48 50, 47.5 68, 48 82 C 59 76, 72 68, 85 60 C 72 53, 59 45, 48 38 Z"/>' +
  '</svg>';

/** The start button for a work whose timed like prompt was skipped: the same pieces on a heart. */
const HEART_START_ICON =
  '<svg viewBox="0 0 120 120" aria-hidden="true">' +
  '<path class="tessvm-start-disc" d="M60 106 C 44 93, 9 70, 9 41 C 9 23, 22 11, 38 11 C 49 11, 56 17, 60 26 C 64 17, 71 11, 82 11 C 98 11, 111 23, 111 41 C 111 70, 76 93, 60 106 Z"/>' +
  '<g class="tessvm-boil">' +
  '<path d="M60 104 C 42 92, 8 71, 10 40 C 11 22, 24 10, 39 12 C 50 13, 56 18, 60 27 C 65 16, 72 10, 83 12 C 99 13, 112 25, 110 42 C 109 71, 77 92, 58 106"/>' +
  '<path d="M61 107 C 45 94, 10 69, 8 42 C 7 24, 21 12, 37 10 C 48 9, 57 16, 61 25 C 63 18, 70 10, 81 10 C 97 10, 110 22, 112 40 C 113 69, 78 94, 62 105 C 61 106, 60 107, 59 107"/>' +
  '<path d="M59 106 C 43 92, 10 70, 9 43 C 8 23, 23 11, 40 11 C 50 11, 55 17, 59 25 C 64 16, 71 12, 82 10 C 99 11, 110 24, 110 39 C 111 70, 75 93, 61 104"/>' +
  '<path d="M62 105 C 44 94, 9 72, 10 41 C 10 21, 22 12, 38 10 C 49 10, 57 18, 60 26 C 64 18, 72 11, 84 11 C 98 12, 112 23, 111 43 C 110 72, 74 93, 57 107"/>' +
  '</g>' +
  '<path class="tessvm-start-hl" transform="translate(4 -3)" d="M50 40 C 50 52, 49.5 68, 50 82 C 61 76, 74 68, 86 61 C 74 54, 61 46, 50 40 Z"/>' +
  '<path class="tessvm-start-play" transform="translate(1 -6)" d="M48 38 C 48 50, 47.5 68, 48 82 C 59 76, 72 68, 85 60 C 72 53, 59 45, 48 38 Z"/>' +
  '</svg>';

/** The loading line: pencil under, highlighter over, and a marker riding its tip. */
const LINE_PATH = "M4 8 C 50 3, 90 12, 130 7 S 210 3, 256 8";
const LOADING_LINE =
  `<svg viewBox="0 0 260 16" aria-hidden="true"><path class="tessvm-line-pencil" d="${LINE_PATH}"/>` +
  `<path class="tessvm-line-ink" pathLength="100" d="${LINE_PATH}"/>` +
  '<g class="tessvm-marker"><g class="tessvm-marker-wiggle">' +
  '<path class="body" d="M2.5 -6 L13 -24 C14 -25.5 16 -26 17.5 -25 C19 -24 19.2 -22.3 18.5 -21 L6.5 -4.5 Z"/>' +
  '<path class="nib" d="M0 0 L2.5 -6 L6.5 -4.5 Z"/><path class="band" d="M5.2 -10.4 L10 -7.6"/>' +
  '</g></g></svg>';

/** Lines shown in turn under the loading line. */
const TIPS = [
  "무대에서 우클릭하면 이전·다음 장면으로 갈 수 있어요",
  "언제든 설정 창에서 tessvm 을 켜고 끌 수 있어요",
  "작품에 저장된 기록은 설정 창에서 파일로 내보낼 수 있어요",
];

/** The boost switch, drawn like the popup's. */
const SWITCH_ICON =
  '<svg viewBox="0 0 62 34" aria-hidden="true">' +
  '<path class="tessvm-switch-pill" d="M17 4 C 30 2, 44 5, 46 4 C 59 5, 60 28, 46 30 C 32 31, 18 29, 15 30 C 1 28, 2 6, 17 4 Z"/>' +
  '<path class="tessvm-switch-knob" d="M45 7 C 53 7, 56 14, 55 18 C 54 25, 47 28, 42 26 C 36 24, 34 17, 37 12 C 39 9, 42 7, 47 8"/>' +
  '</svg>';

const STAGE_STYLE_ID = "tessvm-stage-style";

/**
 * Lets the browser paint before the next thing takes the thread.
 *
 * A frame is what the paint really waits for, but a page in a background tab is
 * given none — waiting only on that would leave the work sitting on its loading
 * line until someone looked at the tab. The timer is the way out of that.
 */
const nextFrame = () =>
  new Promise<void>((done) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        done();
      }
    };
    requestAnimationFrame(finish);
    setTimeout(finish, 50);
  });

export interface MountedPlayer {
  dispose(): void;
  /** The vm reads this each time the block runs, so a live work follows it. */
  setMaskUserId(mask: boolean): void;
  /** Whether the row about blocks this runner does not have yet is shown. */
  setShowNotice(show: boolean): void;
}

/** The answer input and the chart window are tessvm's, so their styles come along. */
function ensureStageStyle(): void {
  if (document.getElementById(STAGE_STYLE_ID)) {
    return;
  }
  const style = document.createElement("style");
  style.id = STAGE_STYLE_ID;
  style.textContent = `${ASK_FIELD_STYLE}\n${CHART_WINDOW_STYLE}\n${EXTRAS_DIALOG_STYLE}`;
  (document.head ?? document.documentElement).appendChild(style);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  parent?: HTMLElement,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  parent?.appendChild(node);
  return node;
}

function iconButton(
  parent: HTMLElement,
  className: string,
  label: string,
  icon: string,
) {
  const button = el("button", `tessvm-btn ${className}`, parent);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = icon;
  return button;
}

/** One line of the right-click menu. A `null` is a divider. */
interface MenuItem {
  label: string;
  icon?: keyof typeof ICONS;
  run(): void;
  disabled?: boolean;
}

/**
 * The right-click menu on the stage.
 *
 * Entry has no such thing, but the bar it copies is gone in full screen and was
 * never there for the scenes, which only the debug panel could move — and the
 * extension has no panel. The lines are built when the menu opens, so they say
 * what the work can do right then.
 */
function mountMenu(
  root: HTMLElement,
  lines: () => Array<MenuItem | null>,
  requiresControl: () => boolean,
): { close(): void; dispose(): void } {
  const menu = el("div", "tessvm-menu", root);
  menu.hidden = true;
  menu.setAttribute("role", "menu");

  const close = () => {
    menu.hidden = true;
  };

  const open = (clientX: number, clientY: number) => {
    menu.textContent = "";
    for (const line of lines()) {
      if (!line) {
        menu.appendChild(document.createElement("hr"));
        continue;
      }
      const item = el("button", "", menu);
      item.type = "button";
      item.innerHTML = line.icon ? ICONS[line.icon] : "";
      el("span", "", item).textContent = line.label;
      item.disabled = Boolean(line.disabled);
      item.onclick = () => {
        close();
        line.run();
      };
    }
    // Measured where it will stand, then pulled back inside the player.
    const box = root.getBoundingClientRect();
    menu.hidden = false;
    menu.style.left = "0px";
    menu.style.top = "0px";
    const size = menu.getBoundingClientRect();
    const left = Math.max(0, Math.min(clientX - box.left, box.width - size.width - 4));
    const top = Math.max(0, Math.min(clientY - box.top, box.height - size.height - 4));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  };

  const onContext = (event: Event) => {
    event.preventDefault();
    const pointer = event as MouseEvent;
    if (requiresControl() && !pointer.ctrlKey) {
      close();
      return;
    }
    open(pointer.clientX, pointer.clientY);
  };
  // Anywhere outside takes it down, including a press the page around us gets.
  const onDown = (event: Event) => {
    if (!menu.hidden && !menu.contains(event.target as Node)) {
      close();
    }
  };
  const onKey = (event: Event) => {
    if ((event as KeyboardEvent).key === "Escape") {
      close();
    }
  };
  root.addEventListener("contextmenu", onContext);
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", close);

  return {
    close,
    dispose() {
      root.removeEventListener("contextmenu", onContext);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
      menu.remove();
    },
  };
}

/**
 * Builds the player into `host` and loads the work. The returned handle is live
 * from the first call, so a host that goes away mid-load is still cleaned up.
 */
export function mountPlayer(
  host: HTMLElement,
  projectId: string,
  groupId: string | null = null,
  svg = true,
  maskUserId = true,
  showNotice = false,
  skipLikes = true,
): MountedPlayer {
  ensureStageStyle();
  // Idle from the start so the cover shows while the work is still on its way.
  const root = el("div", "tessvm-player is-idle", host);
  // Keys belong to the work only while the player has focus; the page around it
  // has its own text fields.
  root.tabIndex = 0;

  const view = el("div", "tessvm-view", root);
  const cover = el("div", "tessvm-cover", view);
  const startButton = el("button", "tessvm-start", cover);
  startButton.type = "button";
  // Only once the work is loaded does this do anything, so it stays out of the
  // way until then.
  startButton.hidden = true;
  startButton.title = "시작하기";
  startButton.setAttribute("aria-label", "시작하기");
  startButton.innerHTML = START_ICON;
  // Bottom-left: play this work once on entry's own runner instead.
  const vanillaButton = el("button", "tessvm-runner-swap is-vanilla", cover);
  vanillaButton.type = "button";
  vanillaButton.setAttribute("aria-label", "바닐라로 실행");
  vanillaButton.innerHTML = `${FLOWER_ICON}<span>바닐라로 실행</span>`;
  // Shown with the start button, once the work has loaded.
  vanillaButton.hidden = true;
  const useVanilla = () =>
    window.postMessage({ __tessvm: "use-vanilla", project: projectId }, location.origin);
  vanillaButton.onclick = useVanilla;
  const loader = el("div", "tessvm-loader", cover);
  const status = el("div", "tessvm-status", loader);
  status.setAttribute("role", "status");
  const statusText = el("span", "tessvm-status-text", status);
  const dots = el("span", "tessvm-dots", status);
  dots.setAttribute("aria-hidden", "true");
  dots.innerHTML = "<span>.</span><span>.</span><span>.</span>";
  const statusPct = el("span", "tessvm-status-pct", status);
  const line = el("div", "tessvm-line", loader);
  line.innerHTML = LOADING_LINE;
  const lineInk = line.querySelector<SVGPathElement>(".tessvm-line-ink")!;
  const marker = line.querySelector<SVGGElement>(".tessvm-marker")!;
  const tips = el("div", "tessvm-tips", loader);
  for (const tip of TIPS) {
    const row = el("span", "", tips);
    el("b", "", row).textContent = "팁";
    row.append(tip);
  }
  /**
   * The loading line. With a fraction the highlighter covers that much and the
   * marker sits at its tip; without one a short stroke runs along the line.
   * An empty text takes the whole loading layer away.
   */
  const setStatus = (text: string, fraction: number | null = null) => {
    loader.hidden = text === "";
    statusText.textContent = text;
    statusPct.textContent = fraction === null ? "" : `${Math.floor(fraction * 100)}%`;
    loader.classList.toggle("is-sweep", fraction === null);
    lineInk.style.strokeDashoffset = fraction === null ? "" : String(100 - fraction * 100);
    if (fraction !== null && typeof lineInk.getTotalLength === "function") {
      const at = lineInk.getPointAtLength(lineInk.getTotalLength() * fraction);
      marker.setAttribute("transform", `translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`);
    }
  };
  setStatus("작품을 불러오는 중", 0);

  const bar = el("div", "tessvm-bar", root);
  const left = el("div", "tessvm-bar-side", bar);
  const stopButton = iconButton(left, "tessvm-stop", "정지", ICONS.stop);
  const pauseButton = iconButton(left, "tessvm-pause", "일시정지", ICONS.pause);
  const coords = el("div", "tessvm-coords", bar);
  const right = el("div", "tessvm-bar-side tessvm-bar-right", bar);
  const boostLabel = el("label", "tessvm-boost", right);
  const boostText = el("span", "tessvm-boost-text", boostLabel);
  boostText.textContent = "부스트모드";
  const boostInput = document.createElement("input");
  boostInput.type = "checkbox";
  boostInput.checked = false;
  boostLabel.appendChild(boostInput);
  el("span", "tessvm-switch", boostLabel).innerHTML = SWITCH_ICON;
  const fullButton = iconButton(
    right,
    "tessvm-full",
    "전체화면",
    ICONS.enterFull,
  );

  const errorBox = el("div", "tessvm-error", root);
  errorBox.hidden = true;

  let handle: TessVmHandle | null = null;
  let cloudStore: CloudClient | null = null;
  let disposed = false;
  let onTick: (() => void) | null = null;
  let menu: { close(): void; dispose(): void } | null = null;
  let bridge: EntryBridge | null = null;

  /** The row's text sits in a span so the highlighter follows its lines. */
  const writeRow = (text: string) => {
    const mark = document.createElement("span");
    mark.textContent = text;
    errorBox.replaceChildren(mark);
  };
  const showError = (text: string) => {
    errorBox.classList.remove("is-notice");
    writeRow(text);
    errorBox.hidden = false;
  };
  /**
   * A standing note, not a failure: kept until an error takes the row over.
   * It is held whether or not it is shown, so the switch can put it up later
   * without the work being loaded again.
   */
  let notice = "";
  const drawNotice = () => {
    if (!notice || !showNotice) {
      errorBox.hidden = true;
      errorBox.textContent = "";
      return;
    }
    errorBox.classList.add("is-notice");
    writeRow(notice);
    errorBox.hidden = false;
  };
  const setNotice = (text: string) => {
    notice = text;
    drawNotice();
  };
  const clearError = () => {
    errorBox.classList.remove("is-notice");
    drawNotice();
  };

  const dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    clearInterval(timer);
    menu?.dispose();
    onTick = null;
    bridge?.dispose();
    bridge = null;
    document.removeEventListener("fullscreenchange", onFullscreen);
    handle?.dispose();
    cloudStore?.dispose();
    handle = null;
    root.remove();
  };

  function onFullscreen(): void {
    const full = document.fullscreenElement === root;
    fullButton.innerHTML = full ? ICONS.exitFull : ICONS.enterFull;
    fullButton.title = full ? "전체화면 끄기" : "전체화면";
    fullButton.setAttribute("aria-label", fullButton.title);
    root.classList.toggle("is-full", full);
    // The bar goes away in full screen, and the button the press landed on goes
    // with it — the keys would then be nobody's. The work takes them back.
    if (full) {
      root.focus({ preventScroll: true });
    }
    handle?.relayout();
  }
  document.addEventListener("fullscreenchange", onFullscreen);

  // One beat drives both the readout and the check that the page still holds us:
  // playentry replaces this part of the page on its own when the route changes.
  const timer = window.setInterval(() => {
    if (!host.isConnected) {
      dispose();
      return;
    }
    if (handle) syncUser(handle);
    onTick?.();
  }, 100);

  fullButton.onclick = () => {
    if (document.fullscreenElement === root) {
      void document.exitFullscreen();
    } else {
      void root
        .requestFullscreen()
        .catch(() => showError("전체화면으로 바꾸지 못했습니다"));
    }
  };

  // A control clicked with the mouse holds the focus afterwards, and the keys go
  // with it — the page would scroll under a live work. The work takes them back.
  // `detail` is 0 when a key worked the control, and that press belongs to
  // someone on their way through the bar with the keyboard.
  bar.addEventListener("click", (event) => {
    if (event.detail > 0 && handle && handle.vm.state !== "stop") {
      root.focus({ preventScroll: true });
    }
  });

  void load().catch((error) => {
    if (disposed) return;
    setStatus("");
    showError(error instanceof Error ? error.message : String(error));
    cloudStore?.dispose();
    cloudStore = null;
  });

  async function load(): Promise<void> {
    let work;
    try {
      work = await fetchWork(projectId, groupId);
    } catch (error) {
      setStatus("");
      showError(error instanceof Error ? error.message : String(error));
      return;
    }
    if (disposed) {
      return;
    }
    // Unless the viewer already chose tessvm on entry's screen.
    if (host.dataset.tessvmRunner !== "tessvm"
        && (work.variables ?? []).some((variable: { name?: unknown }) => variable.name === VANILLA_VARIABLE)) {
      setStatus("");
      useVanilla();
      return;
    }
    const thumb = thumbUrl(work.thumb);
    if (thumb) {
      cover.style.backgroundImage = `url("${thumb}")`;
    }

    // Building the work is one long stretch of work on this thread, so the
    // line above it is given a frame to appear in first.
    setStatus("작품을 Tess 로 옮기는 중");
    await nextFrame();
    // A skipped wait shows as a heart; a skipped gate leaves the button as it was.
    const skipped = skipLikes ? skipLikePrompts(work) : null;
    if (skipLikes) {
      hideLikeOverlays(work);
    }
    if (skipped && skipped.timed > 0) {
      startButton.innerHTML = HEART_START_ICON;
      startButton.classList.add("is-heart");
    }
    let built;
    try {
      built = toTessProject(work);
    } catch (error) {
      setStatus("");
      showError(error instanceof Error ? error.message : String(error));
      return;
    }
    if (disposed) {
      return;
    }
    reportDropped(built.dropped);
    // The build keeps scene order, so the skipped scenes are never entered at all.
    const builtScenes = (built.project.scenes ?? []) as Array<{ id: string }>;
    const sceneRedirects: Record<string, string> = {};
    if (skipped && builtScenes.length === (work.scenes ?? []).length) {
      for (const [from, to] of skipped.redirects) {
        const source = builtScenes[from];
        const target = builtScenes[to];
        if (source && target) sceneRedirects[source.id] = target.id;
      }
    }
    setStatus("실행기를 준비하는 중");
    const shapes = { work: work as WorkShape, built: built.project as WorkShape };

    const tessIdToEntryId = new Map<string, string>();
    const entryIdToTessId = new Map<string, string>();
    const variableMongoIds = new Map<string, string>();
    for (const [entryVar, v] of pairStoredVariables<any, any>(work.variables ?? [], built.project.variables)) {
      tessIdToEntryId.set(String(v.id), String(entryVar.id));
      entryIdToTessId.set(String(entryVar.id), String(v.id));
      if (entryVar._id) {
        variableMongoIds.set(String(v.id), String(entryVar._id));
        entryIdToTessId.set(String(entryVar._id), String(v.id));
      }
    }

    const csrfToken =
      document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ??
      window.parent?.document?.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ??
      (window as any).__NEXT_DATA__?.props?.initialProps?.csrfToken ??
      (window.parent as any)?.__NEXT_DATA__?.props?.initialProps?.csrfToken ??
      "";
    const cloud = new CloudClient(
      projectId,
      csrfToken,
      work.variables ?? [],
      tessIdToEntryId,
      entryIdToTessId,
      variableMongoIds,
    );
    cloudStore = cloud;
    // Only the variable that moved is read back, after anything the work has
    // not sent for it yet has gone out.
    cloud.setBeforeChangeListener((key) => {
      handle?.vm.flushStore(key);
    });
    cloud.setChangeListener((key) => {
      handle?.vm.readStore(key);
    });
    await cloud.connect();
    if (disposed) return;

    try {
      handle = await boot({
        project: built.project,
        store: cloud,
        // What the work saves belongs to the extension, so the settings panel
        // can show it and throw it away (`src/store-db.ts`).
        saveStore: bridgeSaveStore(projectId, String(work.name ?? projectId)),
        container: view,
        sceneRedirects,
        autoStart: false,
        reportCalls: bridgedCalls(pairFunctions(shapes.work, shapes.built)),
        keyTarget: root,
        boost: false,
        svg,
        user: signedInUser(),
        maskUserId,
        // Nothing may be pressed until the work's files are all in.
        onProgress: (done, all) => {
          setStatus("작품을 불러오는 중", all ? done / all : null);
        },
      });
      handle.vm.readStore();
    } catch (error) {
      setStatus("");
      showError(error instanceof Error ? error.message : String(error));
      cloudStore?.dispose();
      cloudStore = null;
      return;
    }
    if (disposed) {
      handle.dispose();
      handle = null;
      cloudStore?.dispose();
      cloudStore = null;
      return;
    }
    setStatus("");
    startButton.hidden = false;
    vanillaButton.hidden = false;
    reportUnsupported(handle);
    ready(handle, shapes);
  }

  /**
   * Blocks this runner does not have yet are compiled away to nothing, so a work
   * that leans on one runs with a piece of it quietly missing — a scene that
   * never builds, a script that never starts. Say so rather than let it look
   * like the work itself is broken.
   */
  function reportUnsupported(live: TessVmHandle): void {
    const blocks = [...live.vm.unknownBlocks.keys()].filter(
      (type) => !type.startsWith("variable:"),
    );
    reportDropped(blocks);
  }

  /** The same notice for blocks that fell out on the way in. */
  function reportDropped(blocks: string[]): void {
    if (!blocks.length) {
      return;
    }
    const shown = blocks.slice(0, 6).join(", ");
    setNotice(
      `이 실행기가 아직 모르는 블록이 ${blocks.length}종 있습니다: ` +
        `${shown}${blocks.length > 6 ? ` 외 ${blocks.length - 6}종` : ""}`,
    );
  }

  function syncUser(live: TessVmHandle): void {
    const user = signedInUser();
    if (live.vm.user?.id !== user?.id || live.vm.user?.nickname !== user?.nickname) {
      live.vm.user = user;
    }
  }

  function ready(live: TessVmHandle, shapes: { work: WorkShape; built: WorkShape }): void {
    syncUser(live);
    const seen = new Set<string>();
    let shown = "";

    const showState = () => {
      const state = live.vm.state;
      // Only when it really changed. Rewriting the button's markup on every beat
      // takes the node the press landed on out of the document before the release,
      // and the browser then never makes that a click.
      if (state !== shown) {
        shown = state;
        root.classList.toggle("is-idle", state === "stop");
        root.classList.toggle("is-paused", state === "pause");
        pauseButton.innerHTML = state === "pause" ? ICONS.play : ICONS.pause;
        pauseButton.title = state === "pause" ? "이어서 하기" : "일시정지";
        pauseButton.setAttribute("aria-label", pauseButton.title);
      }
      bridge?.sync();
      coords.textContent = `X: ${Math.round(live.vm.mouseX)}  Y: ${Math.round(live.vm.mouseY)}`;
    };
    const run = () => {
      if (disposed) return;
      syncUser(live);
      clearError();
      seen.clear();
      live.start();
      root.focus({ preventScroll: true });
      showState();
    };
    const halt = () => {
      live.stop();
      showState();
    };
    const hold = () => {
      if (live.vm.state === "run") {
        live.pause();
      } else if (live.vm.state === "pause") {
        live.start();
      }
      showState();
    };
    // The player's own controls go through `window.Entry.engine`, whose toggles a page script may wrap.
    bridge = mountEntryBridge({
      ...shapes,
      projectId,
      vm: live.vm,
      run,
      stop: halt,
      pause: hold,
      frame: host.parentElement?.querySelector<HTMLIFrameElement>("iframe[data-tessvm-held]") ?? null,
    });
    const start = () => (bridge ? bridge.engine.toggleRun() : run());
    const stop = () => (bridge ? bridge.engine.toggleStop() : halt());
    const pause = () => (bridge ? bridge.engine.togglePause() : hold());

    // Entry stops the whole work on a script error and pops a toast. The work
    // goes back to its start screen here instead, with the reason written small
    // along the bottom.
    live.vm.onError = (error) => {
      const key = `${error.blockId}:${error.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        const target = error.targetId ? live.vm.targetOf(error.targetId) : null;
        showError(
          `오류로 멈췄습니다 — ${target ? `${target.name}: ` : ""}${error.message}`,
        );
      }
      if (live.vm.state !== "stop") {
        stop();
      }
    };

    startButton.onclick = start;
    stopButton.onclick = stop;
    pauseButton.onclick = pause;
    boostInput.onchange = () => {
      live.vm.boost = boostInput.checked;
    };
    boostInput.checked = live.vm.boost;

    const sceneStep = (to: "prev" | "next") => {
      live.vm.ops.startNeighborScene(to);
      root.focus({ preventScroll: true });
    };
    const sceneAt = (offset: number) =>
      live.vm.scenes[
        live.vm.scenes.findIndex((scene) => scene.id === live.vm.currentSceneId) + offset
      ];
    menu = mountMenu(root, () => {
      const state = live.vm.state;
      const still = state === "stop";
      return [
        still || state === "pause"
          ? { label: still ? "시작하기" : "이어서 하기", icon: "play", run: still ? start : pause }
          : { label: "일시정지", icon: "pause", run: pause },
        { label: "정지", icon: "stop", run: stop, disabled: still },
        null,
        { label: "이전 장면", icon: "prev", run: () => sceneStep("prev"), disabled: still || !sceneAt(-1) },
        { label: "다음 장면", icon: "next", run: () => sceneStep("next"), disabled: still || !sceneAt(1) },
        null,
        {
          label: document.fullscreenElement === root ? "전체화면 끄기" : "전체화면",
          icon: document.fullscreenElement === root ? "exitFull" : "enterFull",
          run: () => fullButton.click(),
        },
      ];
    }, () => live.vm.extras.uses.mouseButtons);

    // The work can stop itself, so the bar follows the vm rather than clicks.
    onTick = showState;
    showState();
  }

  return {
    dispose,
    setMaskUserId(mask: boolean) {
      maskUserId = mask;
      if (handle) {
        handle.vm.maskUserId = mask;
      }
    },
    setShowNotice(show: boolean) {
      showNotice = show;
      // Only while the row is not carrying a failure — that one is always shown.
      if (!errorBox.classList.contains("is-notice") && !errorBox.hidden) {
        return;
      }
      drawNotice();
    },
  };
}
