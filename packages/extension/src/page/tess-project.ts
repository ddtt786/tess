/**
 * @fileoverview Turns a playentry work into the work tessvm actually runs.
 *
 * The runner takes the same road here as `tessvm run` does with a `.ent`: the
 * work is decompiled to Tess and compiled back, so what reaches the vm is a
 * project the Tess compiler built, not entry's own. One set of blocks, one set
 * of rules, one thing to fix when something is off.
 *
 * The only thing carried across untouched is where the files are: costumes and
 * sounds keep the urls the site serves them from, and nothing is downloaded to
 * be packed.
 */
import { decompileProject, restoreTableRows } from '../../../decompiler/src/index.ts';
import { compileProject } from '../../../compiler/src/index.ts';
import type { EntryProjectLike } from '../../../tessvm/src/runtime/engine.ts';
import { restoreGpuNames } from '../../../tessvm/src/runtime/function-names.ts';
import { siteAssetUrl, type EntryWork } from './entry-project.ts';

export interface TessBuild {
  project: EntryProjectLike;
  /** The Tess source the work was built from, for the console to look at. */
  source: string;
  /** Blocks that had no Tess form, so the work runs without them. */
  dropped: string[];
}

/** `문장 블록 'X' 은(는) …` — the block's own name out of a decompile warning. */
const DROPPED_BLOCK = /블록 '([^']+)'/;

function droppedBlocks(warnings: string[]): string[] {
  const names = new Set<string>();
  for (const warning of warnings) {
    const name = DROPPED_BLOCK.exec(warning)?.[1];
    if (name) names.add(name);
  }
  return [...names];
}

interface StoredVariable {
  name?: unknown;
  variableType?: unknown;
  isCloud?: unknown;
  isRealTime?: unknown;
}

const isStored = (variable: StoredVariable) => Boolean(variable.isCloud || variable.isRealTime);
const pairKey = (variable: StoredVariable) =>
  `${variable.variableType === 'list' ? 'list' : 'variable'}:${String(variable.name)}`;

/**
 * Pairs the work's shared and real-time variables with the ones the build made.
 * Names may repeat, so same-named variables pair in declaration order, which the
 * decompile and compile both keep.
 */
export function pairStoredVariables<E extends StoredVariable, T extends StoredVariable>(
  entryVariables: readonly E[],
  builtVariables: readonly T[],
): Array<[E, T]> {
  const waiting = new Map<string, T[]>();
  for (const variable of builtVariables) {
    if (!isStored(variable)) continue;
    const key = pairKey(variable);
    const queue = waiting.get(key);
    if (queue) queue.push(variable);
    else waiting.set(key, [variable]);
  }
  const pairs: Array<[E, T]> = [];
  for (const variable of entryVariables) {
    if (!isStored(variable)) continue;
    const built = waiting.get(pairKey(variable))?.shift();
    if (built) pairs.push([variable, built]);
  }
  return pairs;
}

/** Placeholder url that makes no request. */
const NO_FILE = 'data:,';

interface BuiltFiles {
  objects?: Array<{ sprite?: { pictures?: Array<{ fileurl: string; pngurl?: string }>; sounds?: Array<{ fileurl: string }> } }>;
}

/** Replaces file urls outside site file paths with `NO_FILE`. */
function keepSiteFiles(project: BuiltFiles): void {
  const keep = (url: string) => (siteAssetUrl(url) ? url : NO_FILE);
  for (const object of project.objects ?? []) {
    for (const picture of object.sprite?.pictures ?? []) {
      picture.fileurl = keep(picture.fileurl);
      if (picture.pngurl !== undefined) picture.pngurl = keep(picture.pngurl);
    }
    for (const sound of object.sprite?.sounds ?? []) sound.fileurl = keep(sound.fileurl);
  }
}

export function toTessProject(work: EntryWork): TessBuild {
  const decompiled = decompileProject(work as never, [], {
    // Nowhere to write fragment files, and the sizes have to be in the source
    // because there is no file here to measure.
    inline: true,
    sizes: true,
    // The vector is kept as it is; the renderer picks between it and the raster
    // beside it, the same way it does for a work loaded from a file.
    keepSvg: true,
    // Keeps variable monitor positions as on the site; CLI decompiles omit them for readability.
    positions: true,
    // Rows go around the source; a large table would be parsed back row by row.
    tableRows: false,
  });
  const compiled = compileProject(decompiled.source, {
    path: `${work.id}.tess`,
    name: work.name,
    assetUrls: true,
    // Block comments are for the editor, and nothing opens this work in one.
    comments: new Map(),
  });
  if (!compiled.project) {
    const first = compiled.errors[0];
    throw new Error(
      first ? `작품을 옮기지 못했습니다 (${first.line}:${first.column} ${first.message})` : '작품을 옮기지 못했습니다',
    );
  }
  restoreTableRows(compiled.project as never, decompiled.tableRows);
  restoreGpuNames(work.functions ?? [], compiled.project.functions);
  keepSiteFiles(compiled.project as BuiltFiles);
  // The work's own id names it in storage, so shared variables stay with it.
  const project = { ...compiled.project, id: work.id } as unknown as EntryProjectLike;
  return { project, source: decompiled.source, dropped: droppedBlocks(decompiled.warnings) };
}
