/** Decompiler data structures: input project data is typed loosely, generated data strictly. */

/**
 * Raw block data from an external editor; slot values are `any` and checked on use.
 *
 * @example
 * const block: RawBlock = { type: "number", params: [10] };
 */
export interface RawBlock {
  type?: string;
  params?: any[];
  statements?: RawBlock[][];
  [key: string]: any;
}

/**
 * Any entity in the project.
 *
 * @example
 * const entity: RawEntity = { name: "Object1", type: "sprite" };
 */
export type RawEntity = Record<string, any>;

/**
 * One file extracted from an .ent archive.
 *
 * @example
 * const entry: TarEntry = { name: "image.png", data: new Uint8Array([0, 1]) };
 */
export interface TarEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Asset file written alongside the decompiled source.
 *
 * @example
 * const asset: CollectedAsset = { path: "./assets/image.png", data: new Uint8Array([0, 1]) };
 */
export interface CollectedAsset {
  path: string;
  data: Uint8Array;
}

/**
 * A variable or list and its Tess name.
 *
 * @example
 * const varInfo: VarInfo = { identifier: "myVar", isList: false, objectId: null, source: {} };
 */
export interface VarInfo {
  identifier: string;
  isList: boolean;
  objectId: string | null;
  source: RawEntity;
  /** `@이름` — the save manager keeps it, and Tess declares it with `store`. */
  store?: boolean;
}

/**
 * A costume or sound and its Tess name.
 *
 * @example
 * const resource: ResourceInfo = { identifier: "sound1", source: {}, owner: {} };
 */
export interface ResourceInfo {
  identifier: string;
  source: RawEntity;
  owner: RawEntity;
  /**
   * Relative path the asset was written to.
   *
   * @example
   * resource.relativePath = "sounds/jump.mp3";
   */
  relativePath?: string | null;
  /**
   * Whether this is the 1x1 placeholder for an object without costumes.
   *
   * @example
   * resource.blankImage = true;
   */
  blankImage?: boolean;
}

export interface SceneInfo {
  identifier: string;
  displayName: string;
}

export interface ObjectInfo {
  identifier: string;
  displayName: string;
  kind: string;
  sceneId: string;
}

export interface TableInfo {
  identifier: string;
  source: RawEntity;
}

/**
 * A function local and its Tess name.
 *
 * @example
 * const local: FunctionLocal = { name: "localIndex", entryName: "지역 번호", value: 0 };
 */
export interface FunctionLocal {
  name: string;
  /** Original Entry name, written with `as` when it differs from `name`. */
  entryName: string;
  value: string | number;
}

/**
 * Function head: name, parameters and locals; boolean parameters keep the `?` suffix.
 *
 * @example
 * const funcInfo: FunctionInfo = { name: "jump", params: ["height"], locals: [], displayLabel: "Jump {height}" };
 */
export interface FunctionInfo {
  /** The work's own function id, which is what scopes its parameter blocks. */
  id: string;
  name: string;
  params: string[];
  locals: FunctionLocal[];
  displayLabel: string;
  /** Set on the save manager's own functions: `save` and `save async`. */
  saveKind?: 'save' | 'async';
  /** Keeps authored statements after the built-in save operation. */
  saveBody?: boolean;
}

/**
 * One label or parameter in a function head.
 *
 * @example
 * const field: FunctionField = { kind: 'label', text: '점프하기' };
 */
export type FunctionField =
  | { kind: 'label'; text: string }
  | { kind: 'param'; blockType: string | null; boolean: boolean };

/**
 * A function owned by an object, ready to be written inside it.
 *
 * @example
 * const func: OwnedFunction = { id: "func1", entry: funcInfo, createBlock: block };
 */
export interface OwnedFunction {
  id: string;
  entry: FunctionInfo;
  createBlock: RawBlock;
}

/**
 * Output options for decompiling a project.
 *
 * @example
 * const options: DecompileOptions = { sizes: true, keepSvg: false };
 */
export interface DecompileOptions {
  /**
   * Write `size W H` for every costume, not only unmeasurable ones.
   *
   * @example
   * options.sizes = true;
   */
  sizes?: boolean;
  /**
   * Keep SVG costumes as SVG rather than the captured PNG.
   *
   * @example
   * options.keepSvg = true;
   */
  keepSvg?: boolean;
  /**
   * Writes where each variable and list box stands (`at X Y`).
   *
   * A work opened from the site is played as it was laid out, so the runner in
   * the extension asks for these. A source someone will read and edit is
   * tidier without them — entry lays an unplaced box out on its own — so the
   * command line leaves them off.
   */
  positions?: boolean;
  /**
   * Writes every object into the one source instead of a fragment file each.
   * A caller with nowhere to put files — the browser extension — asks for this;
   * `useobject` would otherwise name files that are not there.
   */
  inline?: boolean;
  /**
   * Bytes of one of entry's own bundled costumes, which a work only points at.
   * Left unset, those costumes keep the url they came with.
   */
  builtinAssets?(fileurl: string): Uint8Array | null;
  /** Reports notices as warnings. Off by default. */
  strict?: boolean;
  /**
   * Writes every table row into the source. A runner turns it off: large tables
   * are left out of the text and come back through `restoreTableRows`.
   */
  tableRows?: boolean;
}

/**
 * Context shared by all writers during decompile: name tables and current position.
 *
 * @example
 * const ctx: DecompileContext = { ... };
 */
export interface DecompileContext {
  warnings: Set<string>;
  /** Names entry settles when the block runs — nothing is lost from the source. */
  notices: Set<string>;
  allSizes: boolean;
  /** Whether declarations carry `at X Y` (`DecompileOptions.positions`). */
  positions: boolean;
  keepSvg: boolean;
  varsById: Map<string, VarInfo>;
  globalVars: VarInfo[];
  localVarsByObject: Map<string, VarInfo[]>;
  messagesById: Map<string, string>;
  tablesById: Map<string, TableInfo>;
  objectsById: Map<string, ObjectInfo>;
  scenesById: Map<string, SceneInfo>;
  functionsById: Map<string, FunctionInfo>;
  picturesById: Map<string, ResourceInfo>;
  soundsById: Map<string, ResourceInfo>;
  collectedAssets: CollectedAsset[];
  multiScene: boolean;
  forcedIds: Set<string>;
  functionOwnerById: Map<string, string>;
  functionsByOwner: Map<string, OwnedFunction[]>;
  inFunction: boolean;
  functionOwnerId: string | null;
  /**
   * Scale the object being written was saved with, as the percentages its
   * declaration carries. `scale_x = N` is N% of the costume's own size, so a
   * block that works from the saved scale needs this to be written at all.
   */
  objectScale: { x: number; y: number } | null;
  /** Set while a sprite's own scripts are written; text box statements are dropped there. */
  spriteScripts: boolean;
  /** Every object's saved scale, by object id. */
  scaleById: Map<string, { x: number; y: number }>;
  /** How many loops the block being written sits inside. */
  loopDepth: number;
  /** Objects go into the one source rather than a fragment file each. */
  inline: boolean;
  /**
   * Function id -> its own locals, by the local's id.
   *
   * Both of these are per function rather than one map for the work: a merged
   * work copies a function whole and the copy keeps the original's local ids and
   * parameter block types, so several functions claim the same key. Entry reads
   * each of them out of the **running** function's own tables, so a work with
   * twelve copies of one function works there and only a per-function map here
   * gives the same answer.
   */
  funcLocalsById: Map<string, Map<string, string>>;
  /** Function id -> its own parameters, by `stringParam_xxxx` block type. */
  funcParamsByBlockType: Map<string, Map<string, string>>;
  /** The function whose body is being written, or null outside one. */
  functionId: string | null;
  varName(id: string): string;
  /** Null when the id is not a local of the function whose body is being written. */
  funcLocalName(id: string): string | null;
  funcParamName(blockType: string): string | null;
  pictureName(id: string): string;
  soundName(id: string): string;
  messageName(id: string): string;
  tableName(id: string): string;
}

/**
 * Result of decompiling a project.
 *
 * @example
 * const result: DecompileResult = { source: "...", warnings: [], notices: [], assets: [], name: "Project" };
 */
export interface DecompileResult {
  source: string;
  warnings: string[];
  /** Empty under `strict` — those entries are folded into `warnings`. */
  notices: string[];
  assets: CollectedAsset[];
  name: string;
  /** Rows left out under `tableRows: false`, one list per table in source order. */
  tableRows?: string[][][];
  /** The work's own function records, for a caller that needs their names. */
  functions?: Array<{ id?: unknown; content?: unknown }>;
}
