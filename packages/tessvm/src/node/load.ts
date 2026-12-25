/**
 * @fileoverview Loads a work to run: `.tess` compiles directly, `.ent` is decompiled to Tess first.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileProject, type AssetFile, type CompileDiagnostic, type EntryProject, type SourceMap } from '@tess/compiler';
import { restoreGpuNames } from '../runtime/function-names.ts';

export interface LoadOptions {
  assetDirs?: string[];
  name?: string;
  strict?: boolean;
  /** Where a `.ent` is unpacked to; a temporary folder when omitted. */
  decompileTo?: string;
}

export interface LoadedProject {
  project: EntryProject;
  assets: AssetFile[];
  assetDirs: string[];
  sourceMap?: SourceMap;
  name: string;
  /** The `.tess` entry point that was compiled — the decompiled one for `.ent`. */
  sourcePath: string;
  errors: CompileDiagnostic[];
  warnings: CompileDiagnostic[];
  notices: CompileDiagnostic[];
  /** Set when the input was a `.ent` that had to be decompiled first. */
  decompiledTo?: string;
  decompileWarnings?: string[];
}

/** `.tess` or `.ent` in, a runnable entry project out. */
export async function loadProject(file: string, options: LoadOptions = {}): Promise<LoadedProject> {
  const absolute = path.resolve(file);
  if (/\.ent$/i.test(absolute)) {
    return loadEnt(absolute, options);
  }
  return loadTess(absolute, options);
}

function loadTess(file: string, options: LoadOptions): LoadedProject {
  const source = fs.readFileSync(file, 'utf-8');
  const assetDirs = assetDirsFor(file, options.assetDirs);
  const result = compileProject(source, {
    path: file,
    assetDirs,
    name: options.name,
    strict: options.strict,
  });
  if (!result.project) {
    const first = result.errors[0];
    throw new Error(
      first ? `${path.basename(file)}:${first.line}:${first.column} ${first.message}` : '컴파일 실패',
    );
  }
  return {
    project: result.project,
    assets: result.assets,
    assetDirs,
    sourceMap: result.sourceMap,
    name: options.name ?? result.project.name ?? path.basename(file, path.extname(file)),
    sourcePath: file,
    errors: result.errors,
    warnings: result.warnings,
    notices: result.notices,
  };
}

async function loadEnt(file: string, options: LoadOptions): Promise<LoadedProject> {
  const { decompileEnt, restoreTableRows } = await import('@tess/decompiler');
  const bytes = fs.readFileSync(file);
  // Table rows skip the source: a large table would be parsed back row by row.
  const decompiled = await decompileEnt(bytes, { tableRows: false });
  const outDir =
    options.decompileTo ??
    fs.mkdtempSync(path.join(os.tmpdir(), `tessvm-${path.basename(file, '.ent')}-`));
  fs.mkdirSync(outDir, { recursive: true });
  const mainFile = path.join(outDir, 'main.tess');
  fs.writeFileSync(mainFile, decompiled.source);
  const root = path.resolve(outDir);
  for (const asset of decompiled.assets) {
    const target = path.resolve(root, asset.path);
    // The work's own text names these files. A name that climbs out of the
    // folder is refused rather than written.
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`작품이 폴더 밖의 파일을 가리킵니다: ${asset.path}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }
  const loaded = loadTess(mainFile, {
    ...options,
    name: options.name ?? decompiled.name,
    assetDirs: [...(options.assetDirs ?? []), path.join(outDir, 'assets'), outDir],
  });
  if (loaded.project) {
    restoreTableRows(loaded.project as never, decompiled.tableRows);
    restoreGpuNames(decompiled.functions ?? [], loaded.project.functions);
  }
  loaded.decompiledTo = outDir;
  loaded.decompileWarnings = decompiled.warnings;
  return loaded;
}

/** Same search entry's own tooling does: next to the source, then `assets/`. */
export function assetDirsFor(file: string, extra: string[] = []): string[] {
  const dir = path.dirname(path.resolve(file));
  return [...extra, dir, path.join(dir, 'assets')];
}
