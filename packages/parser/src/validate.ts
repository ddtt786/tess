/**
 * @fileoverview Semantic checks on the AST: text-only commands on objects, foreign object locals in
 * functions, `return` outside functions, `break`/`continue`/`skip` outside loops, duplicate `project`.
 */
import { didYouMean } from '@tess/core';
import {
  BUILTIN_FUNCTIONS,
  OBJECT_PROPERTIES,
  OPTION_KEYWORDS,
  STATE_VALUES,
  TEXT_ONLY_PROPERTIES,
} from '@tess/core';
import type {
  Diagnostic, DoNode, EventNode, Expr, FunctionDeclNode, Identifier, CallNode, Node,
  ObjectMember, ObjectNode, ProgramNode, SceneMember, Stmt, TopLevelItem,
  ValidationResult,
} from './ast.ts';

/** What the walk knows about the place a statement sits in. */
interface WalkContext {
  isText: boolean;
  inFunction: boolean;
  loopDepth: number;
  scope: Set<string>;
  objectLocals: Set<string>;
  functions: Set<string>;
}

/** A node reached by the generic walk, which reads fields it cannot name ahead. */
type AnyNode = Record<string, unknown>;

const LOOP_TYPES = new Set(['Repeat', 'While', 'Until', 'Forever']);

/**
 * Line start table for one file, searched by bisection; per-block `lineAndColumn` scans
 * would cost blocks × file length.
 */
export function lineIndex(source: string): (offset: number) => { line: number; column: number } {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return (offset: number) => {
    const target = Math.min(Math.max(offset, 0), source.length);
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= target) low = mid;
      else high = mid - 1;
    }
    return { line: low + 1, column: target - starts[low]! + 1 };
  };
}

/** Offset to readable line/column. */
export function lineAndColumn(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  for (let i = 0; i < offset && i < source.length; i += 1) {
    if (source[i] === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

/**
 * @param program  Program node from ast()
 * @param source   source text, for error positions
 * @param sources  sources of files brought in by use
 */
export function validate(
  program: ProgramNode,
  source = '',
  sources: Map<string, string> | null = null,
): ValidationResult {
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];

  // One line table per file, built on first use.
  const lookups = new Map<string, ReturnType<typeof lineIndex>>();
  const report = (bucket: Diagnostic[], node: Node | null | undefined, message: string) => {
    // Nodes from `use` files are located in their own file.
    const file = node?.loc?.file;
    const text = (file && sources?.get(file)) ?? source;
    let locate = lookups.get(text);
    if (!locate) {
      locate = lineIndex(text);
      lookups.set(text, locate);
    }
    const { line, column } = locate(node?.loc?.start ?? 0);
    bucket.push({ line, column, file, message, offset: node?.loc?.start ?? 0 });
  };
  const error = (node: Node, message: string) => report(errors, node, message);
  const warn = (node: Node, message: string) => report(warnings, node, message);

  // --- pre-pass -------------------------------------------------------------
  const globals = declaredNames(program.body);
  const knownFunctions = new Set(collectFunctionNames(program.body));
  // name -> objects that declare it as a local. A global function may name one,
  // and then it means that object's variable (compiler/context.ts).
  const localOwners = collectLocalOwners(program.body, globals);
  // Programs that `use` other files can name things this file cannot see, so name-based warnings are off.
  const hasUse = containsUse(program);

  let projectCount = 0;

  for (const item of program.body) visitTopLevel(item);

  // --- visitor --------------------------------------------------------------
  function visitTopLevel(item: TopLevelItem | SceneMember) {
    switch (item.type) {
      case 'Project':
        projectCount += 1;
        if (projectCount === 2) {
          error(item, 'project 블록은 작품 전체에 하나만 선언할 수 있습니다.');
        }
        break;
      case 'Scene':
        item.body.forEach(visitTopLevel);
        break;
      case 'Object':
        visitObject(item);
        break;
      case 'FunctionDecl':
        visitFunction(item, new Set());
        break;
      default:
        break;
    }
  }

  function visitObject(object: ObjectNode) {
    const isText = object.kind === 'text';
    const locals = declaredNames(object.body);
    const objectFunctions = new Set(collectFunctionNames(object.body));

    for (const member of object.body) {
      switch (member.type) {
        case 'Property':
          if (!isText && TEXT_ONLY_PROPERTIES.has(member.name)) {
            error(member, `'${member.name}' 은(는) 글상자(text) 전용 속성입니다. object 에서는 쓸 수 없습니다.`);
          }
          break;
        case 'BoxSize':
          // A sprite takes its size from its costume image; only a text box
          // carries a frame size of its own.
          if (!isText) {
            error(member, `'size 가로 세로' 는 글상자(text) 전용입니다. 모양 크기는 costume 뒤에 적으세요.`);
          }
          break;
        case 'Center':
          // Entry leaves a text box's registration point at 0,0 — only a sprite
          // gets one, taken from its costume.
          if (isText) {
            error(member, `'center 가로 세로' 는 오브젝트(object) 전용입니다. 글상자는 중심점을 옮길 수 없습니다.`);
          }
          break;
        case 'FunctionDecl':
          visitFunction(member, locals);
          break;
        case 'Event':
          walkStatements(member.body, {
            isText,
            inFunction: false,
            loopDepth: 0,
            scope: new Set([...globals, ...locals]),
            objectLocals: locals,
            functions: new Set([...knownFunctions, ...objectFunctions]),
          });
          break;
        default:
          break;
      }
    }
  }

  function visitFunction(fn: FunctionDeclNode, objectLocals: Set<string>) {
    // spec 14.2: functions see only their parameters, locals and globals.
    walkStatements(fn.body, {
      isText: true, // functions are object-agnostic, so no text-box checks
      inFunction: true,
      loopDepth: 0,
      scope: new Set([...globals, ...fn.params]),
      objectLocals,
      functions: knownFunctions,
    });
  }

  function walkStatements(statements: Stmt[], ctx: WalkContext) {
    for (const statement of statements) walkStatement(statement, ctx);
  }

  function walkStatement(statement: Stmt, ctx: WalkContext) {
    switch (statement.type) {
      case 'VarDecl':
      case 'ListDecl':
        walkExpressions(statement.value, ctx);
        ctx.scope.add(statement.name);
        return;

      case 'Return':
        if (!ctx.inFunction) {
          error(statement, 'return 은 function 블록 안에서만 쓸 수 있습니다.');
        }
        break;

      case 'Break':
      case 'Continue':
      case 'Skip':
        if (ctx.loopDepth === 0) {
          const word = { Break: 'break', Continue: 'continue', Skip: 'skip' }[statement.type];
          error(statement, `${word} 은(는) 반복문(repeat/while/until/forever) 안에서만 쓸 수 있습니다.`);
        }
        break;

      case 'TextWrite':
        if (!ctx.isText) {
          error(statement, `'${statement.mode}' 은(는) 글상자(text) 전용 명령입니다.`);
        }
        break;

      case 'Clear':
        if (statement.target === 'text' && !ctx.isText) {
          error(statement, "'clear text' 는 글상자(text) 전용 명령입니다.");
        }
        break;

      case 'Assign':
        if (
          !ctx.isText &&
          statement.target.type === 'Identifier' &&
          TEXT_ONLY_PROPERTIES.has(statement.target.name) &&
          !ctx.scope.has(statement.target.name)
        ) {
          error(statement, `'${statement.target.name}' 은(는) 글상자(text) 전용 속성입니다.`);
        }
        break;

      default:
        break;
    }

    // `hide chart` closes an open table/chart window; chart is not a variable name.
    if (statement.type === 'Hide' && (statement.target as Identifier | null)?.name === 'chart'
      && !ctx.scope.has('chart')) {
      return;
    }

    // Child statement blocks.
    const blocks = childBlocks(statement);
    const innerCtx = LOOP_TYPES.has(statement.type)
      ? { ...ctx, loopDepth: ctx.loopDepth + 1 }
      : ctx;

    const fields = statement as unknown as AnyNode;
    for (const [key, value] of Object.entries(fields)) {
      if (key === 'loc' || key === 'type') continue;
      if (blocks.includes(key)) continue;
      walkExpressions(value, ctx);
    }
    for (const key of blocks) {
      const block = fields[key];
      if (Array.isArray(block)) walkStatements(block as Stmt[], innerCtx);
    }
  }

  function walkExpressions(value: unknown, ctx: WalkContext) {
    if (value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((v) => walkExpressions(v, ctx));
      return;
    }

    const node = value as AnyNode;
    if (node.type === 'Do') {
      walkStatements((node as unknown as DoNode).body, ctx);
      return;
    }
    if (node.type === 'Identifier') checkIdentifier(node as unknown as Identifier, ctx);
    if (node.type === 'Call') checkCall(node as unknown as CallNode, ctx);

    for (const [key, child] of Object.entries(node)) {
      if (key === 'loc' || key === 'type') continue;
      walkExpressions(child, ctx);
    }
  }

  function checkIdentifier(identifier: Identifier, ctx: WalkContext) {
    const { name } = identifier;
    if (ctx.scope.has(name)) return;
    // State values, option keywords and object properties need no declaration.
    if (STATE_VALUES.has(name) || OPTION_KEYWORDS.has(name)) return;
    if (OBJECT_PROPERTIES.has(name) || TEXT_ONLY_PROPERTIES.has(name)) return;

    // A function declared inside an object reads that object's locals directly.
    if (ctx.inFunction && ctx.objectLocals.has(name)) return;

    // A global function may still name one — an entry block holds the variable
    // id, so it means that one object's variable. Keeping the function inside
    // that object says so in the source, and keeps the name unambiguous.
    if (ctx.inFunction && localOwners.has(name)) {
      const owners = localOwners.get(name)!;
      if (owners.length === 1) {
        warn(
          identifier,
          `'${name}' 은(는) ${owners[0]} 의 지역 변수입니다. 이 함수를 ${owners[0]} 안에 선언하는 편이 좋습니다.`,
        );
      } else {
        error(
          identifier,
          `'${name}' 은(는) ${owners.join(', ')} 가 저마다 가진 지역 변수라 어느 것인지 알 수 없습니다. `
          + '이 함수를 그 오브젝트 안에 선언하거나, 값을 매개변수로 전달하세요.',
        );
      }
      return;
    }

    if (!hasUse && !ctx.objectLocals.has(name)) {
      const known = [...ctx.scope, ...ctx.objectLocals, ...STATE_VALUES];
      warn(identifier, `선언되지 않은 이름 '${name}' 입니다.${didYouMean(name, known)}`);
    }
  }

  function checkCall(call: CallNode, ctx: WalkContext) {
    if (BUILTIN_FUNCTIONS.has(call.callee)) return;
    if (ctx.functions.has(call.callee)) return;
    if (!hasUse) {
      const known = [...BUILTIN_FUNCTIONS, ...ctx.functions];
      warn(call, `선언되지 않은 함수 '${call.callee}' 를 호출했습니다.${didYouMean(call.callee, known)}`);
    }
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------------------
//  Helpers
// ---------------------------------------------------------------------------

/** var/list names declared directly in a block list. */
function declaredNames(body: Array<ObjectMember | TopLevelItem | SceneMember>): Set<string> {
  const names = new Set<string>();
  for (const member of body) {
    if (member.type === 'VarDecl' || member.type === 'ListDecl' || member.type === 'TableDecl') {
      names.add(member.name);
    }
  }
  return names;
}

/**
 * name -> names of the objects declaring it as a local. Mirrors what the
 * compiler registers: object-level declarations plus the first one inside an
 * event handler, minus anything the program already declares globally.
 */
function collectLocalOwners(
  body: Array<TopLevelItem | SceneMember>,
  globals: Set<string>,
  owners = new Map<string, string[]>(),
): Map<string, string[]> {
  for (const item of body) {
    if (item.type === 'Scene') collectLocalOwners(item.body, globals, owners);
    if (item.type !== 'Object') continue;
    for (const name of objectLocalNames(item)) {
      if (globals.has(name)) continue;
      if (!owners.has(name)) owners.set(name, []);
      if (!owners.get(name)!.includes(item.name)) owners.get(name)!.push(item.name);
    }
  }
  return owners;
}

/** Every name an object declares, in its body or inside its event handlers. */
function objectLocalNames(object: ObjectNode): Set<string> {
  const names = declaredNames(object.body);
  const walk = (statements: Stmt[]) => {
    for (const statement of statements) {
      if (statement.type === 'VarDecl' || statement.type === 'ListDecl') names.add(statement.name);
      const fields = statement as unknown as AnyNode;
      for (const key of ['consequent', 'alternate', 'body']) {
        const block = fields[key];
        if (Array.isArray(block)) walk(block as Stmt[]);
      }
    }
  };
  for (const member of object.body) if (member.type === 'Event') walk((member as EventNode).body);
  return names;
}

function collectFunctionNames(body: Array<TopLevelItem | SceneMember | ObjectMember>): string[] {
  const names: string[] = [];
  for (const member of body) {
    if (member.type === 'FunctionDecl') names.push(member.name);
    if (member.type === 'Scene' || member.type === 'Object') {
      names.push(...collectFunctionNames(member.body));
    }
  }
  return names;
}

/** Keys of the nested statement blocks a statement holds. */
function childBlocks(statement: Stmt): string[] {
  switch (statement.type) {
    case 'If':
      return statement.alternate ? ['consequent', 'alternate'] : ['consequent'];
    case 'Repeat':
    case 'While':
    case 'Until':
    case 'Forever':
    case 'Bundle':
      return ['body'];
    default:
      return [];
  }
}

function containsUse(node: unknown): boolean {
  if (node === null || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(containsUse);
  if ((node as AnyNode).type === 'Use') return true;
  return Object.entries(node).some(([key, value]) => key !== 'loc' && containsUse(value));
}
