/**
 * @fileoverview Builds the loadable extension folder.
 *
 * No bundler: every module keeps its own file, its own lines and its own name,
 * exactly as the run server serves them. The graph is walked from the entry
 * points, types are stripped, and the import specifiers are pointed at where
 * each file lands — tessvm's browser sources under `vendor/tessvm`, pixi next
 * to them.
 *
 * The content script is the exception. A file listed in `content_scripts` is
 * loaded as a **classic script**, where `import` is a syntax error and nothing
 * in the file runs, so its own small graph is flattened into one script instead.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { icon } from './icons.ts';
import { crxIdText, packCrx, publicKeyOf, signingKey, zipDirectory } from './pack.ts';
import { writeCompatTemplate } from './compat-eo.ts';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const SRC = path.join(ROOT, 'src');
const VM_SRC = path.resolve(ROOT, '../tessvm/src');
const DIST = path.join(ROOT, 'dist');
const DIST_FIREFOX = path.join(DIST, 'firefox');
const VENDOR = path.join(DIST, 'vendor');
const VM_OUT = path.join(VENDOR, 'tessvm');
const PIXI_OUT = path.join(VENDOR, 'pixi.mjs');
const CHEVROTAIN_OUT = path.join(VENDOR, 'chevrotain.mjs');
const DEXIE_OUT = path.join(VENDOR, 'dexie.mjs');
const DEXIE_IO_OUT = path.join(VENDOR, 'dexie-export-import.mjs');

/**
 * The toolchain the extension carries: a work is decompiled to Tess and
 * compiled back before it runs, exactly as `tessvm run` does with a `.ent`.
 * Each package keeps its own folder under `vendor/tess`.
 */
const TESS_PACKAGES = ['core', 'parser', 'compiler', 'decompiler'];
const TESS_ROOTS = TESS_PACKAGES.map((name) => ({
  name,
  src: path.resolve(ROOT, `../${name}`),
  out: path.join(VENDOR, 'tess', name),
}));
/** `@tess/<name>` resolves to that package's entry file. */
const WORKSPACE_ENTRY = new Map(
  TESS_ROOTS.map((root) => [`@tess/${root.name}`, path.join(root.src, 'index.ts')]),
);
const ZIP = path.join(ROOT, 'tessvm-extension.zip');
/** Compat template object file for works edited without the extension. */
const COMPAT_EO = path.resolve(ROOT, '../../assets/tessapi/tessapi.eo');
const CHROME_ZIP = path.join(ROOT, 'tessvm-extension-chrome.zip');
const CRX = path.join(ROOT, 'tessvm-extension.crx');
/** Signing key for the crx. The extension id is derived from it, so it stays put. */
const CRX_KEY = path.join(ROOT, 'crx-key.pem');

/** Loaded as modules, by a document that asks for them. */
const MODULE_ENTRIES = ['page/main.ts', 'page/editor.ts', 'popup/popup.ts', 'background.ts'];
/** Loaded as classic scripts by the browser itself. */
const CLASSIC_ENTRIES = ['content.ts', 'editor.ts'];
const ICON_SIZES = [16, 32, 48, 128];

/** Relative `.ts` specifiers and the bare ones the sources use. */
const RELATIVE_IMPORT = /(['"])(\.\.?\/[^'"]*\.ts)\1/g;
const PIXI_IMPORT = /(['"])pixi\.js\1/g;
const CHEVROTAIN_IMPORT = /(['"])chevrotain\1/g;
const DEXIE_IMPORT = /(['"])dexie\1/g;
const DEXIE_IO_IMPORT = /(['"])dexie-export-import\1/g;
const WORKSPACE_IMPORT = /(['"])(@tess\/[a-z]+)\1/g;
/** `import … from '…';`, and the side-effect form. */
const IMPORT_STATEMENT = /^import\s[\s\S]*?from\s*['"][^'"]*['"];?[^\S\n]*$/gm;
const BARE_IMPORT = /^import\s*['"][^'"]*['"];?[^\S\n]*$/gm;
const EXPORT_KEYWORD = /^export\s+(?=(?:const|let|var|function|class|async)\b)/gm;
const LEFTOVER_MODULE = /^\s*(?:import|export)\b/m;

const read = (file: string) => stripTypeScriptTypes(fs.readFileSync(file, 'utf-8'), { mode: 'strip' });

/** Where one source file lands in the build, by the tree it came from. */
function outputFor(file: string): string {
  const roots = [
    { src: SRC, out: DIST },
    { src: VM_SRC, out: VM_OUT },
    ...TESS_ROOTS,
  ];
  for (const root of roots) {
    const inside = path.relative(root.src, file);
    if (!inside.startsWith('..') && !path.isAbsolute(inside)) {
      return path.join(root.out, inside).replace(/\.ts$/, '.js');
    }
  }
  throw new Error(`확장에 포함할 수 없는 모듈입니다: ${file}`);
}

/** The file a bare `@tess/…` specifier points at. */
function workspaceFile(specifier: string): string {
  const entry = WORKSPACE_ENTRY.get(specifier);
  if (!entry) {
    throw new Error(`확장이 모르는 패키지입니다: ${specifier}`);
  }
  return entry;
}

function link(from: string, to: string): string {
  const relative = path.relative(path.dirname(from), to).split(path.sep).join('/');
  return relative.startsWith('.') ? relative : `./${relative}`;
}

/** What this file imports, as absolute paths. */
function importsOf(file: string): string[] {
  const text = read(file);
  const found: string[] = [];
  for (const [, , specifier] of text.matchAll(RELATIVE_IMPORT)) {
    found.push(path.resolve(path.dirname(file), specifier!));
  }
  for (const [, , specifier] of text.matchAll(WORKSPACE_IMPORT)) {
    found.push(workspaceFile(specifier!));
  }
  return found;
}

/** Strips types and repoints the imports; returns what this file pulls in. */
function emitModule(file: string): string[] {
  const out = outputFor(file);
  const found: string[] = [];
  const code = read(file)
    .replace(RELATIVE_IMPORT, (_match, quote: string, specifier: string) => {
      const target = path.resolve(path.dirname(file), specifier);
      found.push(target);
      return `${quote}${link(out, outputFor(target))}${quote}`;
    })
    .replace(WORKSPACE_IMPORT, (_match, quote: string, specifier: string) => {
      const target = workspaceFile(specifier);
      found.push(target);
      return `${quote}${link(out, outputFor(target))}${quote}`;
    })
    .replace(PIXI_IMPORT, (_match, quote: string) => `${quote}${link(out, PIXI_OUT)}${quote}`)
    .replace(
      CHEVROTAIN_IMPORT,
      (_match, quote: string) => `${quote}${link(out, CHEVROTAIN_OUT)}${quote}`,
    )
    .replace(DEXIE_IMPORT, (_match, quote: string) => `${quote}${link(out, DEXIE_OUT)}${quote}`)
    .replace(
      DEXIE_IO_IMPORT,
      (_match, quote: string) => `${quote}${link(out, DEXIE_IO_OUT)}${quote}`,
    );
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, code);
  return found;
}

function emitModules(roots: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    queue.push(...emitModule(file));
  }
  return seen;
}

/** Dependencies first, so the flattened script declares things before it uses them. */
function inOrder(file: string, seen: Set<string>, out: string[]): void {
  if (seen.has(file)) {
    return;
  }
  seen.add(file);
  for (const dependency of importsOf(file)) {
    inOrder(dependency, seen, out);
  }
  out.push(file);
}

/**
 * Flattens one entry and everything it imports into a single classic script.
 * `new Function` is the check that it really is one — it catches a leftover
 * `import` and a name two of the flattened files both declare.
 */
function emitClassic(entry: string): number {
  const files: string[] = [];
  inOrder(entry, new Set(), files);
  const body = files
    .map((file) =>
      read(file)
        .replace(IMPORT_STATEMENT, '')
        .replace(BARE_IMPORT, '')
        .replace(EXPORT_KEYWORD, ''),
    )
    .join('\n');
  const code = `(() => {\n${body}\n})();\n`;
  const leftover = LEFTOVER_MODULE.exec(code);
  if (leftover) {
    throw new Error(`${path.relative(SRC, entry)}: 모듈 문법이 남았습니다 — ${leftover[0].trim()}`);
  }
  try {
    new Function(code);
  } catch (error) {
    throw new Error(
      `${path.relative(SRC, entry)}: 클래식 스크립트로 읽히지 않습니다 — ${(error as Error).message}`,
    );
  }
  const out = outputFor(entry);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, code);
  return files.length;
}

/** Every specifier an emitted module points at has to be there. */
function checkLinks(): void {
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
      const full = path.join(dir, item.name);
      return item.isDirectory() ? walk(full) : [full];
    });
  for (const file of walk(DIST)) {
    if (!file.endsWith('.js') && !file.endsWith('.mjs')) {
      continue;
    }
    const source = fs.readFileSync(file, 'utf-8');
    for (const [, , specifier] of source.matchAll(/(['"])(\.\.?\/[^'"]*\.m?js)\1/g)) {
      const target = path.resolve(path.dirname(file), specifier!);
      if (!fs.existsSync(target)) {
        throw new Error(`${path.relative(DIST, file)} 가 없는 파일을 가리킵니다: ${specifier}`);
      }
    }
  }
}

/**
 * Every file the manifest names has to be in the build. A missing one is not a
 * warning at install time — firefox refuses the whole add-on ("Extension is
 * invalid"), and chrome quietly drops the part that named it.
 */
function checkManifest(targetDir = DIST): void {
  const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf-8'));
  const named: string[] = [
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
    manifest.action?.default_popup,
    ...(manifest.content_scripts ?? []).flatMap((script: { js?: string[] }) => script.js ?? []),
    ...(manifest.background?.scripts ?? []),
    manifest.background?.service_worker,
  ].filter((item): item is string => typeof item === 'string');
  for (const file of named) {
    if (!fs.existsSync(path.join(targetDir, file))) {
      throw new Error(`manifest.json 이 없는 파일을 가리킵니다: ${file}`);
    }
  }
  if (manifest.default_locale && !fs.existsSync(path.join(targetDir, '_locales', manifest.default_locale))) {
    throw new Error(`manifest.json 의 default_locale 에 맞는 _locales 폴더가 없습니다`);
  }
  for (const group of manifest.web_accessible_resources ?? []) {
    for (const pattern of group.resources ?? []) {
      const prefix = pattern.split('*')[0];
      const at = path.join(targetDir, prefix);
      const exists = fs.existsSync(at) || fs.existsSync(path.dirname(at));
      if (!exists) {
        throw new Error(`web_accessible_resources 가 없는 경로를 가리킵니다: ${pattern}`);
      }
    }
  }
  const contentMatches = (manifest.content_scripts ?? []).flatMap(
    (script: { matches?: string[] }) => script.matches ?? [],
  );
  for (const match of contentMatches) {
    if (!manifest.host_permissions?.includes(match)) {
      throw new Error(`manifest.json 의 host_permissions 에 content_scripts 매칭 주소가 빠졌습니다: ${match}`);
    }
  }
}

/** The folder an installed package sits in, wherever the store put it. */
function packageDir(from: string, name: string): string {
  const require = createRequire(from);
  let dir = path.dirname(require.resolve(name));
  while (!fs.existsSync(path.join(dir, 'package.json'))) {
    const up = path.dirname(dir);
    if (up === dir) {
      throw new Error(`${name} 을(를) 찾지 못했습니다`);
    }
    dir = up;
  }
  return dir;
}

/** One dependency's own esm build, with its source map comment dropped. */
function copyVendor(from: string, name: string, inside: string, out: string): void {
  const source = path.join(packageDir(from, name), inside);
  const code = fs.readFileSync(source, 'utf-8')
    .replace(/\n?\/\/# sourceMappingURL=.*$/, '\n')
    // An addon names the library it sits on; nothing resolves a bare name here.
    .replace(DEXIE_IMPORT, (_match, quote: string) => `${quote}${link(out, DEXIE_OUT)}${quote}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, code);
}

const rel = (file: string) => path.relative(process.cwd(), file);

/**
 * The manifest each browser gets. `browser_specific_settings` is firefox's own
 * key; chrome has no use for it and its store checks the manifest for keys it
 * does not know.
 */
function writeManifest(target: 'chrome' | 'firefox', targetDir = DIST): void {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf-8'));
  if (target === 'chrome') {
    delete manifest.browser_specific_settings;
    // Chrome runs the worker as a service worker; firefox as an event page.
    manifest.background = { service_worker: 'background.js', type: 'module' };
  }
  fs.writeFileSync(path.join(targetDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function copy(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

function writeIcons(): void {
  const dir = path.join(DIST, 'icons');
  fs.mkdirSync(dir, { recursive: true });
  for (const size of ICON_SIZES) {
    fs.writeFileSync(path.join(dir, `icon-${size}.png`), icon(size));
    fs.writeFileSync(path.join(dir, `icon-off-${size}.png`), icon(size, 'off'));
  }
}

fs.rmSync(DIST, { recursive: true, force: true });
const modules = emitModules(MODULE_ENTRIES.map((entry) => path.join(SRC, entry)));
let flattened = 0;
for (const entry of CLASSIC_ENTRIES) {
  flattened += emitClassic(path.join(SRC, entry));
}
copyVendor(path.join(ROOT, '../tessvm/package.json'), 'pixi.js', 'dist/pixi.min.mjs', PIXI_OUT);
copyVendor(
  path.join(ROOT, '../parser/package.json'),
  'chevrotain',
  'lib/chevrotain.min.mjs',
  CHEVROTAIN_OUT,
);
copyVendor(
  path.join(ROOT, '../tessvm/package.json'),
  'dexie',
  'dist/modern/dexie.min.mjs',
  DEXIE_OUT,
);
copyVendor(
  path.join(ROOT, 'package.json'),
  'dexie-export-import',
  'dist/dexie-export-import.mjs',
  DEXIE_IO_OUT,
);
copy(path.join(SRC, 'player.css'), path.join(DIST, 'player.css'));
copy(path.join(SRC, 'popup', 'popup.html'), path.join(DIST, 'popup', 'popup.html'));
copy(path.join(SRC, 'popup', 'popup.css'), path.join(DIST, 'popup', 'popup.css'));
writeIcons();
checkLinks();

// Copy common compiled files to the dedicated Firefox dist directory before manifest generation
fs.mkdirSync(DIST_FIREFOX, { recursive: true });
for (const item of fs.readdirSync(DIST)) {
  if (item === 'firefox') continue;
  fs.cpSync(path.join(DIST, item), path.join(DIST_FIREFOX, item), { recursive: true });
}

// Firefox build: unpacked into dist/firefox, packed as ZIP
writeManifest('firefox', DIST_FIREFOX);
checkManifest(DIST_FIREFOX);
zipDirectory(DIST_FIREFOX, ZIP);

// Chrome build: unpacked in dist (excluding firefox/), packed as CHROME_ZIP
writeManifest('chrome', DIST);
checkManifest(DIST);
zipDirectory(DIST, CHROME_ZIP, ['firefox']);

writeCompatTemplate(COMPAT_EO);

const lines = [
  `확장을 만들었습니다: ${rel(DIST)} (크롬용) · ${rel(DIST_FIREFOX)} (파이어폭스용) (모듈 ${modules.size}개 · 내용 스크립트 ${flattened}개)`,
  `파이어폭스용 묶음: ${rel(ZIP)}`,
  `크롬용 묶음: ${rel(CHROME_ZIP)} (웹스토어에 올리는 것은 이 zip 입니다)`,
  `tessapi 템플릿: ${rel(COMPAT_EO)}`,
];
if (process.argv.includes('--crx')) {
  const fresh = !fs.existsSync(CRX_KEY);
  const key = signingKey(CRX_KEY);
  fs.writeFileSync(CRX, packCrx(fs.readFileSync(CHROME_ZIP), key));
  lines.push(`크롬 crx: ${rel(CRX)} · 확장 id ${crxIdText(publicKeyOf(key))}`);
  lines.push(
    fresh
      ? `서명 키를 새로 만들었습니다: ${rel(CRX_KEY)} — 확장 id 가 이 키에서 나오므로 잃어버리면 안 됩니다.`
      : `서명 키: ${rel(CRX_KEY)}`,
  );
}
console.log(lines.join('\n'));
