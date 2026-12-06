/**
 * Checks that keys pressed in the replaced player do not leak to the page (space scrolling the tab).
 * Reference: `Entry.Utils.captureKeyEvent` blocks defaults while running, except in inputs and
 * for shortcut combinations. Loaded type-stripped on jsdom.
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

/** Renderer that draws nothing; key handling needs only this. */
const stubRenderer = () => ({
  canvasRect: () => ({ left: 0, top: 0, width: 640, height: 360 }),
  overlayView: null,
  flush() {},
});

/**
 * Mounts `bindInput` on jsdom with the extension's layout: stage, answer input and
 * control-bar buttons under one `root`.
 */
function mountInput(t: any) {
  const dom = new JSDOM(
    '<!doctype html><body><div id="root" tabindex="0">'
      + '<div id="view"></div><input id="ask" type="text"><button id="stop"></button>'
      + '</div></body>',
    { pretendToBeVisual: true },
  );
  t.after(() => dom.window.close());

  const source = stripTypeScriptTypes(
    fs.readFileSync(path.join(root, 'packages/tessvm/src/web/boot.ts'), 'utf-8'),
    { mode: 'strip' },
  );
  const sandbox: Record<string, unknown> = { window: dom.window, document: dom.window.document };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    `${source.replace(/^import[^;]*;$/gm, '').replace(/^export /gm, '')}\nthis.bind = bindInput;`,
    sandbox,
  );

  const fired: Array<[string, string | undefined]> = [];
  const stage = {
    state: 'run',
    pressedKeys: new Set<number>(),
    targets: [],
    mouseX: 0,
    mouseY: 0,
    mouseDown: false,
    clickedEntityId: null,
    fireEvent: (event: string, filter?: string) => {
      fired.push([event, filter]);
      return [];
    },
    fireEventOn: () => [],
  };
  const document_ = dom.window.document;
  const view = document_.getElementById('view')!;
  const player = document_.getElementById('root')!;
  (sandbox.bind as any)(stage, stubRenderer(), view, player, []);

  /** Presses a key and returns whether the page could still use it. */
  const press = (on: string, init: Record<string, unknown>, type = 'keydown') => {
    let sawIt = false;
    const watch = () => { sawIt = true; };
    document_.addEventListener(type, watch);
    const event = new dom.window.KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
    document_.getElementById(on)!.dispatchEvent(event);
    document_.removeEventListener(type, watch);
    return { prevented: event.defaultPrevented, reachedPage: sawIt };
  };
  return { press, stage, fired };
}

test('작품 안에서 누른 키는 페이지로 가지 않는다', (t) => {
  const { press } = mountInput(t);

  // Space does not scroll the tab.
  assert.deepEqual(press('root', { code: 'Space' }), { prevented: true, reachedPage: false });
  assert.deepEqual(press('root', { code: 'ArrowDown' }), { prevented: true, reachedPage: false });
  assert.deepEqual(press('root', { code: 'KeyA' }), { prevented: true, reachedPage: false });
  // Same on release.
  assert.deepEqual(
    press('root', { code: 'Space' }, 'keyup'),
    { prevented: true, reachedPage: false },
  );
});

test('대답 입력칸과 조작줄 단추의 키는 그대로 둔다', (t) => {
  const { press } = mountInput(t);

  for (const on of ['ask', 'stop']) {
    assert.deepEqual(press(on, { code: 'Space' }), { prevented: false, reachedPage: true }, on);
    assert.deepEqual(press(on, { code: 'ArrowLeft' }), { prevented: false, reachedPage: true }, on);
  }
});

test('브라우저 단축키 조합은 그대로 둔다', (t) => {
  const { press } = mountInput(t);

  assert.equal(press('root', { code: 'KeyR', ctrlKey: true }).prevented, false);
  assert.equal(press('root', { code: 'KeyC', metaKey: true }).prevented, false);
  assert.equal(press('root', { code: 'ArrowLeft', altKey: true }).prevented, false);
  // Works read ctrl itself, so the key alone (not a combination) belongs to the work.
  assert.equal(press('root', { code: 'ControlLeft', ctrlKey: true }).prevented, true);
});

test('작품이 돌지 않는 동안에는 페이지가 키를 그대로 쓴다', (t) => {
  const { press, stage } = mountInput(t);

  for (const state of ['stop', 'pause']) {
    stage.state = state;
    assert.deepEqual(press('root', { code: 'Space' }), { prevented: false, reachedPage: true }, state);
  }
});

/**
 * Held keys repeat keydown, and Entry raises each as an event (`captureKeyEvent` does not
 * dedupe), so a key-press move keeps going.
 */
test('키를 누르고 있으면 되풀이되는 keydown 도 그대로 올라간다', (t) => {
  const { press, fired, stage } = mountInput(t);

  press('root', { code: 'ArrowRight' });
  press('root', { code: 'ArrowRight', repeat: true });
  press('root', { code: 'ArrowRight', repeat: true });
  assert.deepEqual(fired, [
    ['keyPress', '39'],
    ['keyPress', '39'],
    ['keyPress', '39'],
  ]);
  assert.deepEqual([...stage.pressedKeys], [39], '눌린 키는 한 번만 담깁니다');

  // Release clears it; pressing again raises it again.
  press('root', { code: 'ArrowRight' }, 'keyup');
  assert.deepEqual([...stage.pressedKeys], []);
  press('root', { code: 'ArrowRight' });
  assert.equal(fired.length, 4);
});
