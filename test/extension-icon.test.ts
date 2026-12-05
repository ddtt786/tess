/** Verifies the toolbar icon follows the runner switch. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { icon } from '../packages/extension/icons.ts';

function background(enabled: boolean) {
  const icons: Array<Record<string, string>> = [];
  let changed: (changes: Record<string, { newValue?: unknown }>, area: string) => void = () => {};
  const worker = {
    api: {
      action: { setIcon: async ({ path }: { path: Record<string, string> }) => { icons.push(path); } },
      runtime: {},
      storage: { onChanged: { addListener(listener: typeof changed) { changed = listener; } } },
    },
    readSettings: async () => ({ enabled, svg: true, mask: true, notice: false, skipLikes: true }),
    readWork: async () => ({}),
    writeWork: async () => {},
    ENABLED_KEY: 'enabled',
  };
  const source = stripTypeScriptTypes(
    fs.readFileSync(new URL('../packages/extension/src/background.ts', import.meta.url), 'utf8'),
  ).replace(/^import[^;]*;/gm, '').replace(/^export /gm, '');
  vm.createContext(worker);
  vm.runInContext(source, worker);
  return { icons, change: (changes: Record<string, { newValue?: unknown }>, area = 'local') => changed(changes, area) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('작업자는 시작할 때 저장된 실행기 상태로 아이콘을 맞춘다', async () => {
  const { icons } = background(false);
  await tick();
  assert.equal(icons.at(-1)?.[16], 'icons/icon-off-16.png');
});

test('툴바 아이콘은 실행기 스위치를 따라 바뀐다', async () => {
  const { icons, change } = background(true);
  await tick();
  assert.equal(icons.at(-1)?.[32], 'icons/icon-32.png');
  change({ enabled: { newValue: false } });
  assert.equal(icons.at(-1)?.[32], 'icons/icon-off-32.png');
  change({ svg: { newValue: false } });
  change({ enabled: { newValue: true } }, 'sync');
  assert.equal(icons.at(-1)?.[32], 'icons/icon-off-32.png');
  change({ enabled: { newValue: true } });
  assert.equal(icons.at(-1)?.[16], 'icons/icon-16.png');
});

test('켜짐과 꺼짐 아이콘은 다르다', () => {
  assert.notDeepEqual(icon(16, 'on'), icon(16, 'off'));
});
