import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { JSDOM } from 'jsdom';

const source = (file: string) => stripTypeScriptTypes(fs.readFileSync(
  new URL(`../packages/extension/src/${file}`, import.meta.url), 'utf8',
)).replace(/^import[^;]*;/gm, '').replace(/^export /gm, '');
const A = '0123456789abcdef01234567';
const B = '89abcdef0123456789abcdef';

async function setup() {
  const dom = new JSDOM(`<div id="a"><iframe src="/iframe/${A}"></iframe></div><div id="b"></div>`, {
    url: `https://playentry.org/project/${A}`, runScripts: 'outside-only',
  });
  const page = dom.window;
  const mounted: string[] = [];
  const disposed: string[] = [];
  let change: (values: object, area: string) => void = () => {};
  Object.assign(page, {
    api: {
      runtime: { getURL: (path: string) => `https://extension.invalid/${path}` },
      storage: { onChanged: { addListener(fn: typeof change) { change = fn; } } },
    },
    readSettings: async () => ({ enabled: true, svg: true, mask: true, notice: false, skipLikes: true }),
    ENABLED_KEY: 'enabled', SVG_KEY: 'svg', MASK_KEY: 'mask', NOTICE_KEY: 'notice', LIKES_KEY: 'skipLikes',
    mountPlayer(host: HTMLElement, id: string) {
      mounted.push(id);
      const root = page.document.createElement('section');
      root.className = 'test-player';
      host.append(root);
      return { dispose() { disposed.push(id); root.remove(); }, setMaskUserId() {}, setShowNotice() {} };
    },
  });
  const context = dom.getInternalVMContext();
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };
  vm.runInContext(source('content.ts'), context);
  await flush();
  vm.runInContext(`(() => { ${source('page/main.ts')}; window.stopPageScan = () => observer.disconnect(); })();`, context);
  await flush();
  return {
    page, mounted, disposed, flush,
    frame: page.document.querySelector('iframe')!,
    hosts: () => [...page.document.querySelectorAll<HTMLElement>('[data-tess-project]')],
    setting(key: string, value: boolean) { change({ [key]: { newValue: value } }, 'local'); },
    close() {
      vm.runInContext('observer.disconnect(); window.stopPageScan();', context);
      page.close();
    },
  };
}

test('사이트가 같은 iframe 주소를 다시 지정해도 원래 실행기는 다시 표시되지 않는다', async () => {
  const s = await setup();
  try {
    s.frame.src = `/iframe/${A}`;
    await s.flush();
    assert.equal(s.frame.getAttribute('src'), 'about:blank');
    assert.equal(s.frame.style.visibility, 'hidden');
    assert.equal(s.hosts().length, 1);
    assert.deepEqual(s.mounted, [A]);
  } finally { s.close(); }
});

test('같은 iframe에서 다른 작품으로 이동하면 이전 실행기를 해제하고 새 작품 하나만 연다', async () => {
  const s = await setup();
  try {
    s.frame.src = `/iframe/${B}`;
    await s.flush();
    assert.equal(s.frame.getAttribute('src'), 'about:blank');
    assert.deepEqual(s.hosts().map(h => h.dataset.tessProject), [B]);
    assert.deepEqual(s.mounted, [A, B]);
    assert.deepEqual(s.disposed, [A]);
  } finally { s.close(); }
});

test('사이트가 iframe을 새 노드로 교체하면 남아 있는 이전 실행기도 정리한다', async () => {
  const s = await setup();
  try {
    const next = s.page.document.createElement('iframe');
    next.src = `/iframe/${B}`;
    s.frame.replaceWith(next);
    await s.flush();
    assert.deepEqual(s.hosts().map(h => h.dataset.tessProject), [B]);
    assert.deepEqual(s.mounted, [A, B]);
    assert.deepEqual(s.disposed, [A]);
    next.remove();
    await s.flush();
    assert.equal(s.hosts().length, 0);
    assert.deepEqual(s.disposed, [A, B]);
  } finally { s.close(); }
});

test('iframe을 다른 부모로 이동하거나 호스트만 지워도 실행기 한 개를 복구한다', async () => {
  const s = await setup();
  try {
    s.page.document.getElementById('b')!.append(s.frame);
    await s.flush();
    assert.equal(s.hosts().length, 1);
    assert.equal(s.hosts()[0].parentElement!.id, 'b');
    s.hosts()[0].remove();
    await s.flush();
    assert.equal(s.hosts().length, 1);
    assert.equal(s.page.document.querySelectorAll('.test-player').length, 1);
  } finally { s.close(); }
});

test('설정 변경과 끄기·켜기를 반복해도 실행기나 앵커가 중복되지 않는다', async () => {
  const s = await setup();
  try {
    for (let i = 0; i < 3; i++) {
      s.setting('svg', i % 2 === 0);
      await s.flush();
      s.setting('enabled', false);
      await s.flush();
      assert.equal(s.hosts().length, 0);
      assert.equal(s.frame.getAttribute('src'), `/iframe/${A}`);
      s.setting('enabled', true);
      await s.flush();
      assert.equal(s.hosts().length, 1);
      assert.equal(s.page.document.querySelectorAll('.tess-frame-anchor').length, 1);
      assert.equal(s.page.document.querySelectorAll('.test-player').length, 1);
    }
  } finally { s.close(); }
});

test('분리했던 iframe을 다시 삽입하면 원래 작품 ID로 실행기를 복구한다', async () => {
  const s = await setup();
  try {
    s.frame.remove();
    await s.flush();
    assert.equal(s.hosts().length, 0);
    s.page.document.getElementById('a')!.append(s.frame);
    await s.flush();
    assert.deepEqual(s.hosts().map(h => h.dataset.tessProject), [A]);
    assert.equal(s.frame.getAttribute('src'), 'about:blank');
    assert.equal(s.page.document.querySelectorAll('.test-player').length, 1);
  } finally { s.close(); }
});

test('확장 매니페스트는 content_scripts의 모든 대상을 host_permissions에 포함한다', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../packages/extension/manifest.json', import.meta.url), 'utf8'));
  const contentMatches = (manifest.content_scripts ?? []).flatMap(
    (script: { matches?: string[] }) => script.matches ?? [],
  );
  assert.ok(Array.isArray(manifest.host_permissions), 'host_permissions must be an array');
  for (const match of contentMatches) {
    assert.ok(manifest.host_permissions.includes(match), `host_permissions must include ${match}`);
  }
});

test('바닐라 실행을 고르면 엔트리 실행기를 되살리고 왼쪽 아래 단추로 tessvm 에 돌아온다', async () => {
  const s = await setup();
  const post = (data: object) => s.page.dispatchEvent(new s.page.MessageEvent('message', { data, source: s.page as never }));
  const swap = () => s.page.document.querySelector<HTMLButtonElement>('.tessvm-runner-swap');
  try {
    post({ __tessvm: 'use-vanilla', project: A });
    await s.flush();
    assert.equal(s.frame.getAttribute('src'), `/iframe/${A}`);
    assert.equal(s.frame.style.visibility, '');
    assert.equal(s.hosts().length, 0);
    assert.deepEqual(s.disposed, [A]);
    assert.equal(swap()?.previousElementSibling, s.frame);
    assert.equal(swap()?.getAttribute('aria-label'), 'tessvm으로 실행');
    assert.equal(s.page.document.getElementById('a')!.style.position, 'relative');

    swap()!.click();
    await s.flush();
    assert.equal(swap(), null);
    assert.equal(s.frame.getAttribute('src'), 'about:blank');
    assert.equal(s.hosts().length, 1);
    assert.equal(s.hosts()[0]!.dataset.tessvmRunner, 'tessvm', '작품의 $VANILLA 는 이제 무시합니다');
  } finally { s.close(); }
});

test('바닐라로 바꾼 뒤 확장을 끄고 켜면 선택이 지워져 tessvm 으로 다시 시작한다', async () => {
  const s = await setup();
  const post = (data: object) => s.page.dispatchEvent(new s.page.MessageEvent('message', { data, source: s.page as never }));
  const swaps = () => s.page.document.querySelectorAll('.tessvm-runner-swap').length;
  try {
    post({ __tessvm: 'use-vanilla', project: A });
    await s.flush();
    post({ __tessvm: 'vanilla-running', project: A, running: true });
    await s.flush();
    s.setting('enabled', false);
    await s.flush();
    assert.equal(swaps(), 0);
    assert.equal(s.hosts().length, 0);
    assert.equal(s.frame.getAttribute('src'), `/iframe/${A}`);
    s.setting('enabled', true);
    await s.flush();
    assert.equal(swaps(), 0);
    assert.equal(s.frame.getAttribute('src'), 'about:blank');
    assert.equal(s.hosts().length, 1);
    assert.equal(s.hosts()[0]!.dataset.tessvmRunner, undefined);
    assert.equal(s.page.document.querySelectorAll('.tess-frame-anchor').length, 1);
    // A later choice of entry's runner starts with the button showing.
    post({ __tessvm: 'use-vanilla', project: A });
    await s.flush();
    assert.equal(swaps(), 1);
  } finally { s.close(); }
});

test('엔트리 실행기가 도는 동안만 tessvm 으로 돌아가는 단추를 숨기고, 멈추면 다시 보인다', async () => {
  const s = await setup();
  const post = (data: object) => s.page.dispatchEvent(new s.page.MessageEvent('message', { data, source: s.page as never }));
  const swaps = () => s.page.document.querySelectorAll('.tessvm-runner-swap').length;
  try {
    post({ __tessvm: 'use-vanilla', project: A });
    await s.flush();
    assert.equal(swaps(), 1);
    post({ __tessvm: 'vanilla-running', project: A, running: true });
    await s.flush();
    assert.equal(swaps(), 0);
    assert.equal(s.page.document.getElementById('a')!.style.position, '');
    s.frame.src = `/iframe/${A}`;
    await s.flush();
    assert.equal(swaps(), 0, '도는 동안에는 다시 붙지 않습니다');
    assert.equal(s.frame.getAttribute('src'), `/iframe/${A}`);
    post({ __tessvm: 'vanilla-running', project: A, running: false });
    await s.flush();
    assert.equal(swaps(), 1);
    // Another work in the same frame goes back to tessvm.
    s.frame.src = `/iframe/${B}`;
    await s.flush();
    assert.equal(swaps(), 0);
    assert.equal(s.frame.getAttribute('src'), 'about:blank');
    assert.deepEqual(s.hosts().map((host) => host.dataset.tessProject), [B]);
  } finally { s.close(); }
});
