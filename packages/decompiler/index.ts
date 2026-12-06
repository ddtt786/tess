/**
 * @fileoverview Entry point of @tess/decompiler: turns Entry works back into readable Tess source.
 */
import { decompileProject as decompile } from "./src/index.ts";
import { builtinAssets } from "./src/node.ts";
import type { DecompileOptions, DecompileResult, RawEntity, TarEntry } from "./src/types.ts";

/**
 * Decompiles an Entry work to Tess, taking Entry's bundled default costumes from the installed entryjs.
 * In the browser, call `decompileProject` from `src/index.ts` directly.
 */
export function decompileProject(
  project: RawEntity,
  entries: TarEntry[],
  options: DecompileOptions = {},
): DecompileResult {
  return decompile(project, entries, { builtinAssets: builtinAssets(), ...options });
}

export { decompileEnt } from "./src/node.ts";
export { restoreTableRows } from "./src/index.ts";
export { readTar } from "./src/tar.ts";
export type * from "./src/types.ts";
