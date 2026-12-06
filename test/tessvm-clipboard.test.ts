/**
 * Checks clipboard and pointer-lock prompts (`packages/tessvm/src/web/extras.ts`): copy asks, paste
 * shows a self-dismissing notice (not for the answer input), and `다시 묻지 않기` is remembered per page.
 * Loaded type-stripped on jsdom.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Renderer that draws nothing; paste needs only this. */
const stubRenderer = () => ({ canvasRect: () => ({ left: 0, top: 0, width: 640, height: 360 }) });

/** Mounts `bindExtras` on jsdom inside a stage box with canvas and answer input, like the run page. */
function mountExtras(t: any) {
  const dom = new JSDOM(
    '<!doctype html><body><div id="player" tabindex="0"><button id="start"></button>'
      + '<div id="view"><div id="frame"><canvas id="canvas"></canvas>'
      + '<form class="tessvm-ask"><input id="answer" type="text"></form>'
      + '</div></div></div><textarea id="comment"></textarea></body>',
    { pretendToBeVisual: true },
  );
  t.after(() => dom.window.close());

  // Timers are held so dismissals need no real waiting.
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  dom.window.setTimeout = ((run: () => void) => {
    timers.set(nextTimer, run);
    return nextTimer++;
  }) as never;

  const source = stripTypeScriptTypes(
    fs.readFileSync(path.join(root, 'packages/tessvm/src/web/extras.ts'), 'utf-8'),
    { mode: 'strip' },
  );
  // Copy is limited to once a second, so the clock is driven by hand.
  let clock = 100_000;
  const copied: string[] = [];
  const sandbox: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    clearTimeout: (id: number) => timers.delete(id),
    performance: { now: () => clock },
    // jsdom has no clipboard; a stub records writes.
    navigator: {
      clipboard: {
        writeText: (text: string) => {
          copied.push(text);
          return Promise.resolve();
        },
      },
    },
    Node: dom.window.Node,
    Element: dom.window.Element,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    `${source.replace(/^import[^;]*;$/gm, '').replace(/^export /gm, '')}\nthis.bind = bindExtras;`,
    sandbox,
  );

  const pasted: string[] = [];
  const machine = {
    state: 'run',
    extras: {
      host: null as unknown,
      uses: { clipboard: true, cursor: false, mouseLock: false, scroll: false },
      pasted: (text: string) => pasted.push(text),
      lockChanged: () => undefined,
      moved: () => undefined,
      scrolled: () => undefined,
    },
  };
  const document_ = dom.window.document;
  const view = document_.getElementById('view')!;
  const frame = document_.getElementById('frame')!;
  // jsdom has no pointer lock; a stub stands in for the stage taking it.
  const locks: number[] = [];
  (view as any).requestPointerLock = () => {
    locks.push(1);
    return undefined;
  };
  const cleanups: Array<() => void> = [];
  const binding = (sandbox.bind as any)(machine, stubRenderer(), frame, view, cleanups);

  const dialog = () => frame.querySelector('.tessvm-ask-permission') as HTMLElement;
  return {
    machine,
    pasted,
    copied,
    locks,
    binding,
    cleanups,
    host: () => machine.extras.host as any,
    /** Lets the copy interval pass. */
    advance: (ms: number) => {
      clock += ms;
    },
    dialog,
    dialogOpen: () => dialog().hidden === false,
    /** Presses a dialog button; `keep` ticks `다시 묻지 않기` first. */
    answer(confirm: boolean, keep = false) {
      const box = dialog().querySelector('.tessvm-permit-keep input') as HTMLInputElement;
      box.checked = keep;
      const button = dialog().querySelector(
        confirm ? '.tessvm-permit-allow' : '.tessvm-permit-deny',
      ) as HTMLElement;
      button.dispatchEvent(new dom.window.Event('click', { bubbles: true }));
    },
    notice: () => frame.querySelector('.tessvm-notice') as HTMLElement | null,
    focus(on: string) {
      (document_.getElementById(on) as HTMLElement).focus();
    },
    /** One paste; the listener is on the window, so only the origin matters. */
    paste(on: string, text: string) {
      const event = new dom.window.Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        value: { getData: () => text },
      });
      document_.getElementById(on)!.dispatchEvent(event);
    },
    /** Runs the pending timer that dismisses the notice. */
    runTimers() {
      const waiting = [...timers.values()];
      timers.clear();
      waiting.forEach((run) => run());
    },
  };
}

test('무대에 붙여넣으면 클립보드를 읽었다는 알림이 떴다가 사라진다', (t) => {
  const page = mountExtras(t);
  page.paste('canvas', '붙여넣기');

  assert.deepEqual(page.pasted, ['붙여넣기'], '값은 작품으로 들어갑니다');
  const notice = page.notice()!;
  assert.ok(notice, '알림 자리가 있습니다');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent ?? '', /클립보드/);

  page.runTimers();
  assert.equal(notice.hidden, true, '스스로 사라집니다');
});

test('대답 입력칸에 붙여넣으면 알림은 뜨지 않는다', (t) => {
  const page = mountExtras(t);
  page.paste('answer', '대답');

  assert.deepEqual(page.pasted, ['대답'], '값은 그대로 작품으로 들어갑니다');
  assert.equal(page.notice()?.hidden, true, '칸에 글이 보이므로 알릴 것이 없습니다');
});

test('작품이 도는 중이 아니거나 페이지의 다른 칸에 붙여넣으면 아무 일도 없다', (t) => {
  const page = mountExtras(t);
  // Outside the stage, like playentry.org's comment box around the extension.
  page.focus('comment');
  page.paste('comment', '댓글');
  assert.deepEqual(page.pasted, []);
  assert.equal(page.notice()?.hidden, true);

  page.machine.state = 'stop';
  page.paste('canvas', '멈춘 사이');
  assert.deepEqual(page.pasted, [], '멈춘 작품은 클립보드를 읽지 않습니다');
  assert.equal(page.notice()?.hidden, true);
});

/**
 * The extension's start button and control bar sit outside the stage and keep focus after a press;
 * they are not text fields, so paste there belongs to the work.
 */
test('무대 밖 단추에 포커스가 있어도 붙여넣기는 작품으로 간다', (t) => {
  const page = mountExtras(t);
  page.focus('start');
  page.paste('start', '시작 단추를 누른 뒤');
  assert.deepEqual(page.pasted, ['시작 단추를 누른 뒤']);

  // Same for focus on the player box itself (after pressing the stage).
  page.focus('player');
  page.paste('player', '무대를 누른 뒤');
  assert.deepEqual(page.pasted.length, 2);
});

test('붙여넣기에는 간격도 한도도 없다', (t) => {
  const page = mountExtras(t);
  for (let i = 0; i < 5; i += 1) {
    page.paste('canvas', `${i}`);
  }
  assert.deepEqual(page.pasted, ['0', '1', '2', '3', '4']);

  // Paste goes through even while a permission dialog is open.
  page.host().copy('복사할 글');
  assert.equal(page.dialogOpen(), true);
  page.paste('canvas', '창이 서 있는 동안');
  assert.equal(page.pasted.at(-1), '창이 서 있는 동안');
});

test('복사는 다시 묻지 않기를 켜면 그다음부터 묻지 않고 복사한다', async (t) => {
  const page = mountExtras(t);
  page.host().copy('첫 번째');
  assert.equal(page.dialogOpen(), true);
  page.answer(true, true);
  assert.deepEqual(page.copied, ['첫 번째']);

  page.advance(2000);
  page.host().copy('두 번째');
  assert.equal(page.dialogOpen(), false, '두 번째는 묻지 않습니다');
  await Promise.resolve();
  assert.deepEqual(page.copied, ['첫 번째', '두 번째']);
  assert.match(page.notice()?.textContent ?? '', /복사/, '대신 복사했다고 알립니다');
});

test('복사를 다시 묻지 않기로 거절하면 그다음부터 묻지도 복사하지도 않는다', (t) => {
  const page = mountExtras(t);
  page.host().copy('첫 번째');
  page.answer(false, true);
  assert.deepEqual(page.copied, []);

  page.advance(2000);
  page.host().copy('두 번째');
  assert.equal(page.dialogOpen(), false);
  assert.deepEqual(page.copied, []);
});

test('마우스 잠금도 다시 묻지 않기를 켜면 다음 실행부터 바로 가져간다', (t) => {
  const page = mountExtras(t);
  page.host().lock(true);
  assert.equal(page.dialogOpen(), true);
  page.answer(true, true);
  assert.equal(page.locks.length, 1);

  // Stopping returns granted permissions but keeps remembered answers.
  page.host().release();
  page.host().lock(true);
  assert.equal(page.dialogOpen(), false, '다시 묻지 않습니다');
  assert.equal(page.locks.length, 2);
});

test('허용 창을 누른 것은 무대 클릭으로 작품에 가지 않는다', (t) => {
  const page = mountExtras(t);
  const view = page.dialog().closest('#view')!;
  const reached: string[] = [];
  for (const type of ['pointerdown', 'mousedown', 'click']) {
    view.addEventListener(type, () => reached.push(type));
  }
  page.host().lock(true);
  const allow = page.dialog().querySelector('.tessvm-permit-allow')!;
  const win = page.dialog().ownerDocument.defaultView!;
  allow.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
  allow.dispatchEvent(new win.Event('mousedown', { bubbles: true }));
  page.answer(true);
  assert.deepEqual(reached, [], '창 위의 누름은 무대가 받지 않습니다');
  assert.equal(page.locks.length, 1, '허용한 그 클릭에서 바로 잠급니다');
});
