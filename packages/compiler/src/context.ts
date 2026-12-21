/** Compile context: block creation, symbol tables (objects, scenes, variables, signals, functions) and diagnostics. */
import { createIdFactory, seedFrom } from './ids.ts';
import type { IdFactory } from './ids.ts';
import { commentKey, makeComment } from './comments.ts';
import { tessvmMessageId } from '@tess/core';
import { lineIndex } from '@tess/parser';
import type { Expr, Node } from '@tess/parser';
import type {
  CompileCache, CompileDiagnostic, CompiledFunction, CompiledObject,
  CompileOptions, EntryBlock, EntryMessage, EntryParam, EntryScene, EntryTable,
  EntryVariable, FunctionScope, ResourceRef, SourceMap, VariableRef,
} from './types.ts';

/**
 * Basic structure of one Entry block.
 *
 * @param id block id
 * @param type block type
 * @param params block params
 * @param statements nested statements
 * @returns Entry block
 * @example
 * const block = makeBlock('uuid-123', 'text_write', ['Hello']);
 */
export function makeBlock(
  id: string,
  type: string,
  params: EntryParam[] = [],
  statements: EntryBlock[][] = [],
): EntryBlock {
  return {
    id,
    x: 0,
    y: 0,
    type,
    params,
    statements,
    movable: null,
    deletable: 1,
    emphasized: false,
    readOnly: null,
    copyable: true,
    assemble: true,
    extensions: [],
  };
}

export class Context {
  /** Line table per file, built once since every block records a location. */
  #lineLookups = new Map<string, (offset: number) => { line: number; column: number }>();

  source: string;

  sources: Map<string, string> | null;

  options: CompileOptions;

  assetFiles: Array<{ source: string; target: string }>;

  comments: Map<string, string>;

  newId: IdFactory;

  errors: CompileDiagnostic[];

  warnings: CompileDiagnostic[];

  notices: CompileDiagnostic[];

  sourceMap: SourceMap;

  currentNode: Node | null;

  aiUtilizeBlocks: Set<string>;

  forcedResourceIds: Set<string>;

  scenes: EntryScene[];

  sceneByName: Map<string, EntryScene>;

  objects: CompiledObject[];

  objectByName: Map<string, CompiledObject>;

  variables: EntryVariable[];

  globals: Map<string, EntryVariable>;

  messages: EntryMessage[];

  messageByName: Map<string, EntryMessage>;

  tables: EntryTable[];

  tableByName: Map<string, EntryTable>;

  expansionBlocks: Set<string>;

  functions: CompiledFunction[];

  functionByName: Map<string, CompiledFunction>;

  runtimeFunctions: Map<string, CompiledFunction>;

  object: CompiledObject | null;

  locals: Map<string, EntryVariable>;

  funcScope: FunctionScope | null;

  constructor(source: string, options: CompileOptions = {}) {
    this.source = source;
    this.sources = options.sources ?? null;
    this.options = options;
    this.assetFiles = [];
    this.comments = options.comments ?? new Map();
    this.newId = createIdFactory(seedFrom(options.seed ?? source));
    this.errors = [];
    this.warnings = [];
    this.notices = [];

    // Block id -> Tess source location, so the debug panel can map a failing block back to its line.
    this.sourceMap = {};
    this.currentNode = null; // AST node of the statement being compiled (for location tagging)
    // AI module names used; written to project.aiUtilizeBlocks.
    this.aiUtilizeBlocks = new Set();
    // Real Entry ids pinned by `force id "..."` on costume/sound declarations (SPEC-ADDENDUM 1.4).
    // Kept apart from all generated ids so a costume-name typo cannot match an unrelated id.
    this.forcedResourceIds = new Set();

    // Symbol tables
    this.scenes = [];           // { id, name }
    this.sceneByName = new Map();
    this.objects = [];          // { id, name, kind, ... }
    this.objectByName = new Map();
    this.variables = [];        // Entry variables entries
    this.globals = new Map();   // name -> variable entry
    this.messages = [];
    this.messageByName = new Map();
    this.tables = [];           // Entry project.tables entries
    this.tableByName = new Map();
    this.expansionBlocks = new Set(); // project.expansionBlocks, set when expansion blocks are used
    this.functions = [];        // { id, name, node, params, isValue, owner }
    this.functionByName = new Map();
    this.runtimeFunctions = new Map(); // functions the compiler generates (scale_x/scale_y)

    // Current compile position
    this.object = null;         // current object
    this.locals = new Map();    // object-local variables, name -> entry
    this.funcScope = null;      // inside a function: { name, params:Set, localVars:Map }
  }

  // --- diagnostics ----------------------------------------------------------
  error(node: Node | null | undefined, message: string): null {
    this.#report(this.errors, node, message);
    return null;
  }

  warn(node: Node | null | undefined, message: string): null {
    this.#report(this.warnings, node, message);
    return null;
  }

  /**
   * A name entry resolves when the block runs, so the build is complete
   * without it. `strict` reports these as warnings instead.
   */
  notice(node: Node | null | undefined, message: string): null {
    this.#report(this.notices, node, message);
    return null;
  }

  #report(bucket: CompileDiagnostic[], node: Node | null | undefined, message: string) {
    const offset = node?.loc?.start ?? 0;
    const file = node?.loc?.file;
    const { line, column } = this.#positionIn(file, offset);
    bucket.push({ line, column, file, offset, message });
  }

  /**
   * Line and column for an offset in one of the compiled files.
   *
   * Every block records where it came from, so this runs once per block. The
   * line table for each file is built the first time that file is asked about.
   */
  #positionIn(file: string | null | undefined, offset: number) {
    const key = file ?? '';
    let lookup = this.#lineLookups.get(key);
    if (lookup === undefined) {
      lookup = lineIndex((file && this.sources?.get(file)) ?? this.source);
      this.#lineLookups.set(key, lookup);
    }
    return lookup(offset);
  }

  // --- block creation -------------------------------------------------------
  block(type: string, params: EntryParam[] = [], statements: EntryBlock[][] = []): EntryBlock {
    const block = makeBlock(this.newId(), type, params, statements);
    this.#recordLocation(block);
    return block;
  }

  /** Records the source location of the block just made in sourceMap. */
  #recordLocation(block: EntryBlock) {
    const node = this.currentNode;
    if (!node?.loc) return;
    const file = node.loc.file ?? this.options.path ?? null;
    const start = this.#positionIn(file, node.loc.start);
    const end = this.#positionIn(file, node.loc.end ?? node.loc.start);
    this.sourceMap[block.id] = {
      file, line: start.line, column: start.column, endLine: end.line, endColumn: end.column,
    };
  }

  /** Moves source comments onto Entry block comments. */
  applyComment<T extends EntryBlock | null>(node: Node, block: T): T {
    if (!block) return block;
    const text = this.comments.get(commentKey(node));
    if (text) block.comment = makeComment(text);
    return block;
  }

  /** Number literal block. */
  number(value: number | string): EntryBlock {
    return this.block('number', [String(value)]);
  }

  /** String literal block. */
  text(value: number | string): EntryBlock {
    return this.block('text', [String(value)]);
  }

  /** Angle literal block (rotation blocks only). */
  angle(value: number | string): EntryBlock {
    return this.block('angle', [String(value)]);
  }

  // --- symbol lookup --------------------------------------------------------
  /** Variable/list by name: parameter -> function local -> object local -> global. */
  lookupVariable(name: string): VariableRef | null {
    if (this.funcScope) {
      if (this.funcScope.params.has(name)) return { kind: 'param', name };
      // Entry function locals are referenced as `functionId_hash`, not by name.
      if (this.funcScope.localVars.has(name)) {
        return { kind: 'funcLocal', name, id: this.funcScope.localVars.get(name)!.id };
      }
      // A function declared inside an object sees that object's locals.
      const owned = this.locals.get(name);
      if (owned) return { kind: 'variable', entry: owned };
      const scoped = this.globals.get(name);
      if (scoped) return { kind: 'variable', entry: scoped };
      // A local named from a global function: an entry block carries the
      // variable id, so it always means one object's variable. Source has only
      // the name, so it means the same thing while exactly one object owns it.
      return this.lookupObjectLocal(name);
    }
    const local = this.locals.get(name);
    if (local) return { kind: 'variable', entry: local };
    const global = this.globals.get(name);
    return global ? { kind: 'variable', entry: global } : null;
  }

  /**
   * Finds an object local from a place that belongs to no object. Several
   * objects owning the name leaves nothing to pick between them.
   */
  lookupObjectLocal(name: string): VariableRef | null {
    const owners = this.objects.filter((object) => object.locals?.has(name));
    if (owners.length === 0) return null;
    if (owners.length > 1) {
      return { kind: 'ambiguousLocal', name, owners: owners.map((object) => object.name) };
    }
    return { kind: 'variable', entry: owners[0]!.locals.get(name)!, owner: owners[0] };
  }

  /**
   * Finds a costume/sound name declared by exactly one object, for a place
   * that belongs to none (a global function). Several objects sharing the
   * name leaves nothing to pick between them — same shape as lookupObjectLocal.
   */
  lookupObjectResource(kind: 'pictures' | 'sounds', name: string): ResourceRef | null {
    const owners = this.objects.filter((object) => object[kind].has(name));
    if (owners.length === 0) return null;
    if (owners.length > 1) return { kind: 'ambiguous', owners: owners.map((object) => object.name) };
    return { kind: 'found', asset: owners[0]![kind].get(name)! };
  }

  /** Object name -> Entry object id. */
  objectId(name: string): string | null {
    return this.objectByName.get(name)?.id ?? null;
  }

  /** Names usable as values here; candidates for typo suggestions. */
  knownNames(): string[] {
    const names = [...this.globals.keys(), ...this.locals.keys()];
    if (this.funcScope) {
      names.push(...this.funcScope.params.keys(), ...this.funcScope.localVars.keys());
      // A global function can name an object's local, so those are candidates too.
      for (const object of this.objects) names.push(...(object.locals?.keys() ?? []));
    }
    return names;
  }

  /** Signal name -> Entry message id, created when missing. */
  messageId(name: string): string {
    let message = this.messageByName.get(name);
    if (!message) {
      message = { id: tessvmMessageId(name) ?? this.newId(), name };
      this.messages.push(message);
      this.messageByName.set(name, message);
    }
    return message.id;
  }
}
