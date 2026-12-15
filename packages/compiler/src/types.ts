/**
 * @fileoverview Entry project.json structures as Entry reads them, plus compiler-internal types
 * (see "Compiler internal types" below).
 */
import type { Expr, FunctionDeclNode, ObjectNode, ParseRoot } from '@tess/parser';
import type { CompilerHost } from './host.ts';

/**
 * Value a block param slot can hold.
 * @example
 * const param: EntryParam = "문자열 값";
 */
export type EntryParam = EntryBlock | string | number | boolean | null;

/**
 * One Entry block; `statements` holds nested block lists of C-shaped blocks (e.g. loops).
 * @example
 * const block: EntryBlock = { id: "ab12", type: "move_direction", params: [10], ... };
 */
export interface EntryBlock {
  id: string;
  x: number;
  y: number;
  type: string;
  params: EntryParam[];
  statements: EntryBlock[][];
  movable: number | null;
  deletable: number;
  emphasized: boolean;
  readOnly: number | null;
  copyable: boolean;
  assemble: boolean;
  extensions: unknown[];
  comment?: EntryComment;
}

/**
 * Comment attached to a block.
 * @example
 * const comment: EntryComment = { value: "이 블록은 이동을 담당합니다.", visible: true, ... };
 */
export interface EntryComment {
  x: number;
  y: number;
  width: number;
  height: number;
  value: string;
  readOnly: boolean;
  visible: boolean;
  display: boolean;
  movable: boolean;
  isOpened: boolean;
  deletable: number;
  type: string;
}

export interface EntryScene {
  id: string;
  name: string;
}

export interface EntryMessage {
  id: string;
  name: string;
}

/** Entry's internal kind for variables, lists, slides, timer and answer. */
export type VariableType = 'variable' | 'list' | 'slide' | 'timer' | 'answer';

export interface EntryVariable {
  id: string;
  name: string;
  visible: boolean;
  value: string | number | boolean;
  variableType: VariableType;
  isCloud: boolean;
  isRealTime: boolean;
  cloudDate: boolean;
  object: string | null;
  x: number;
  y: number;
  /** Lists only. */
  array?: Array<{ data: string | number | boolean }>;
  width?: number;
  height?: number;
  /** Slide variables only — the ends its slider runs between. */
  minValue?: number;
  maxValue?: number;
}

export interface EntryTable {
  id: string;
  name: string;
  object: string | null;
  fields: string[];
  data: string[][];
  chart: unknown[];
}

/**
 * Local variable created on a function call and dropped on return.
 * @example
 * const local: FuncLocalVariable = { id: "loc1", name: "임시변수", value: 0 };
 */
export interface FuncLocalVariable {
  id: string;
  name: string;
  value: string | number;
}

export interface EntryFunction {
  id: string;
  type: string;
  localVariables: FuncLocalVariable[];
  useLocalVariables: boolean;
  content: string;
}

export interface EntryPicture {
  id: string;
  name: string;
  filename: string;
  fileurl: string;
  /** Raster copy of the same costume; vector-drawn costumes only. */
  pngurl?: string;
  imageType?: string;
  dimension?: { width: number; height: number };
  ext?: string;
}

export interface EntrySound {
  id: string;
  name: string;
  filename: string;
  fileurl: string;
  duration?: number;
  ext?: string;
}

/** Asset type covering pictures and sounds. */
export type EntryAsset = EntryPicture & EntrySound;

/**
 * Position, size and rotation of an object on stage.
 * @example
 * const entity: EntryEntity = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 90, ... };
 */
export interface EntryEntity {
  x: number;
  y: number;
  regX: number;
  regY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  direction: number;
  width: number;
  height: number;
  font: string;
  visible: boolean;
  /** Text boxes only. */
  colour?: string;
  text?: string;
  textAlign?: number;
  lineBreak?: boolean;
  bgColor?: string;
  underLine?: boolean;
  strike?: boolean;
  fontSize?: number;
}

export interface EntryObject {
  id: string;
  name: string;
  script: string;
  objectType: 'sprite' | 'textBox';
  rotateMethod: string;
  scene: string;
  sprite: { pictures: EntryPicture[]; sounds: EntrySound[] };
  lock: boolean;
  entity: EntryEntity;
  text?: string;
  selectedPictureId?: string | null;
}

export interface EntryProject {
  objects: EntryObject[];
  scenes: EntryScene[];
  variables: EntryVariable[];
  messages: EntryMessage[];
  functions: EntryFunction[];
  tables: EntryTable[];
  speed: number;
  interface: { menuWidth: number; canvasWidth: number; object: string | null };
  expansionBlocks: string[];
  aiUtilizeBlocks: string[];
  hardwareLiteBlocks: unknown[];
  externalModules: unknown[];
  externalModulesLite: unknown[];
  name: string;
  isPracticalCourse: boolean;
  description?: string;
}

// ============================================================================
//  Compiler internal types
// ============================================================================

/**
 * A problem (error, warning or notice) found while compiling.
 * @example
 * const diag: CompileDiagnostic = { line: 10, column: 5, offset: 150, message: "구문 오류" };
 */
export interface CompileDiagnostic {
  line: number;
  column: number;
  offset: number;
  message: string;
  file?: string;
  detail?: string | null;
}

/**
 * Source location a generated block came from.
 * @example
 * const span: SourceSpan = { file: "main.tess", line: 1, column: 0, endLine: 1, endColumn: 10 };
 */
export interface SourceSpan {
  file: string | null;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export type SourceMap = Record<string, SourceSpan>;

/**
 * Asset file copied into the build output.
 * @example
 * const asset: AssetFile = { source: "./image.png", target: "temp/image/image.png" };
 */
export interface AssetFile {
  source: string;
  target: string;
}

/** Time spent per compile pipeline stage. */
export interface PhaseTiming {
  label: string;
  ms: number;
}

/** An object while compiling, before final assembly. */
export interface CompiledObject {
  id: string;
  key: string;
  name: string;
  kind: string;
  scene: EntryScene;
  node: ObjectNode;
  pictures: Map<string, EntryPicture>;
  sounds: Map<string, EntrySound>;
  locals: Map<string, EntryVariable>;
  defaultPicture: EntryPicture | null;
  properties: Map<string, Expr>;
  boxSize: { width: number; height: number } | null;
  center: { x: number; y: number } | null;
  script: EntryBlock[][];
}

/** A user function while compiling. */
export interface CompiledFunction {
  id: string;
  name: string;
  /** The declaration it came from; absent for the ones the compiler generates. */
  node?: FunctionDeclNode;
  /** Name of the object that declared it, or null for a global function. */
  owner?: string | null;
  params: string[];
  booleanParams?: Set<string>;
  /** Parameter name -> the entry block type that reads it. */
  paramTypes: Map<string, string>;
  isValue: boolean;
  localVariables: FuncLocalVariable[];
  /** Set on the functions the compiler writes itself (scale setters, power). */
  generated?: boolean;
  type?: string;
  content?: EntryBlock[][];
}

/** Which kind of variable a name resolves to at its use. */
export type VariableRef =
  | { kind: 'param'; name: string }
  | { kind: 'funcLocal'; name: string; id: string }
  | { kind: 'variable'; entry: EntryVariable; owner?: CompiledObject }
  | { kind: 'ambiguousLocal'; name: string; owners: string[] };

/** Lookup result for a costume or sound referenced by name. */
export type ResourceRef =
  | { kind: 'found'; asset: EntryPicture | EntrySound }
  | { kind: 'ambiguous'; owners: string[] };

/** Parameter and local scope for compiling a function body. */
export interface FunctionScope {
  name: string;
  /** Parameter name -> the entry block type that reads it. */
  params: Map<string, string>;
  /** Local variable name -> its entry id and the name entry shows. */
  localVars: Map<string, { id: string; displayName: string }>;
}

/** Options passed to `compileProject`. */
export interface CompileOptions {
  path?: string;
  assetDirs?: string[];
  name?: string;
  readFile?: (file: string) => string;
  /**
   * Stops the build on errors and reports notices as warnings. Off by default:
   * a build keeps whatever compiled and states what it dropped.
   */
  strict?: boolean;
  cache?: CompileCache;
  seed?: string;
  sources?: Map<string, string> | null;
  comments?: Map<string, string>;
  onPhase?: (phase: PhaseTiming) => void;
  /** Where `use` and costume files are read from. Empty when left unset. */
  host?: CompilerHost;
  /**
   * Takes each costume and sound path as the address the work loads from,
   * instead of packing a file under `temp/`. A caller whose assets already sit
   * behind urls — the browser extension — asks for this; the size and length
   * then have to be in the source, which is what the decompiler writes.
   */
  assetUrls?: boolean;
}

/** Cache of parsed trees reused in watch mode. */
export interface CompileCache {
  asts: Map<string, { text: string; ast: ParseRoot }>;
  reused: number;
  parsed: number;
}

/**
 * Outputs, errors, warnings and notices of one compile.
 * @example
 * const result: CompileResult = { ok: true, project: myProject, errors: [], warnings: [], notices: [], assets: [], timings: [] };
 */
export interface CompileResult {
  ok: boolean;
  project: EntryProject | null;
  errors: CompileDiagnostic[];
  warnings: CompileDiagnostic[];
  /** Things entry settles at run time, so they stop no build. Empty under `strict`. */
  notices: CompileDiagnostic[];
  assets: AssetFile[];
  sourceMap?: SourceMap;
  timings: PhaseTiming[];
}
