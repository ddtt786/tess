/**
 * @fileoverview The parts of decompiling that need a filesystem.
 *
 * Everything else in this package runs anywhere, so the entry that reads a
 * `.ent` and the lookup of entry's own bundled costumes live here on their own
 * and are handed in to the portable core.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLocalRuntime } from '@tess/player';
import { readTar } from './tar.ts';
import { decompileProject } from './index.ts';
import type { DecompileOptions, DecompileResult } from './types.ts';

// Entry's default object assets are not in the work file; they are copied from the installed
// entryjs (folder `entry-js` or `entryjs`, by version) into assets/.
const BUILTIN_ASSET = /(?:^|\/)bower_components\/[^/]+\/(images\/[^?#]+)$/;

/** entryjs from the working folder first, then from where tess is installed. */
function findRuntimeDir(): string | null {
  return findLocalRuntime() ?? findLocalRuntime(path.dirname(fileURLToPath(import.meta.url)));
}

/** Bytes of a bundled default resource, or null. */
export function builtinAssets(): (fileurl: string) => Uint8Array | null {
  let dir: string | null | undefined;
  return (fileurl) => {
    const match = BUILTIN_ASSET.exec(fileurl ?? '');
    if (!match) return null;
    if (dir === undefined) dir = findRuntimeDir();
    if (!dir) return null;
    // Paths come from other people's works; anything outside the package is not read.
    if (match[1]!.split('/').includes('..')) return null;
    const file = path.join(dir, match[1]!);
    return fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file) : null;
  };
}

/**
 * Decompiles .ent bytes to Tess source.
 *
 * @param bytes .ent file bytes
 * @param options decompile options
 * @returns decompile result
 * @example
 * const result = await decompileEnt(buffer, { sizes: true });
 */
export async function decompileEnt(
  bytes: Buffer,
  options: DecompileOptions = {},
): Promise<DecompileResult> {
  const entries = await readTar(bytes);
  const projectEntry = entries.find((e) => e.name.endsWith('project.json'));
  if (!projectEntry) {
    throw new Error('project.json 을 찾지 못했습니다 — .ent(엔트리 작품) 파일이 맞는지 확인하세요.');
  }
  const project = JSON.parse(new TextDecoder('utf-8').decode(projectEntry.data));
  return {
    ...decompileProject(project, entries, { builtinAssets: builtinAssets(), ...options }),
    functions: project.functions ?? [],
  };
}
