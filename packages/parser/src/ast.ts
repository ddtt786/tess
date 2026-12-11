/**
 * Tess AST node shapes, built by the visitor and read by validator, compiler and decompiler;
 * `type` is the discriminant.
 */

/**
 * Half-open source range; `end` is excluded.
 *
 * @example
 * const loc: Loc = { start: 0, end: 10 };
 */
export interface Loc {
  start: number;
  end: number;
  /**
   * File path, set on nodes from files brought in by `use`.
   *
   * @example
   * loc.file = "other.tess";
   */
  file?: string;
}

interface Base {
  loc: Loc;
}

// ----------------------------------------------------------------------------
//  Expressions
// ----------------------------------------------------------------------------
export interface StringNode extends Base {
  type: 'String';
  value: string;
}

export interface NumberNode extends Base {
  type: 'Number';
  value: number;
}

export interface BooleanNode extends Base {
  type: 'Boolean';
  value: boolean;
}

export interface ColorNode extends Base {
  type: 'Color';
  value: string;
}

export interface TransparentNode extends Base {
  type: 'Transparent';
}

export interface Identifier extends Base {
  type: 'Identifier';
  name: string;
}

/**
 * A single option keyword such as a rotation method; may have no span.
 *
 * @example
 * const kw: KeywordNode = { type: 'Keyword', name: 'left_right' };
 */
export interface KeywordNode {
  type: 'Keyword';
  name: string;
  loc?: Loc;
}

export interface BinaryNode extends Base {
  type: 'Binary';
  operator: string;
  left: Expr;
  right: Expr;
}

export interface UnaryNode extends Base {
  type: 'Unary';
  operator: 'not' | '-';
  argument: Expr;
}

export interface CallNode extends Base {
  type: 'Call';
  callee: string;
  arguments: Expr[];
}

export interface IndexNode extends Base {
  type: 'Index';
  target: Expr;
  index: Expr;
  column: Expr | null;
}

export interface ListLiteralNode extends Base {
  type: 'ListLiteral';
  elements: Expr[];
}

/** `do(문장, …)` in a value slot: runs the statements in order and leaves no value. */
export interface DoNode extends Base {
  type: 'Do';
  body: Stmt[];
}

export type Expr =
  | StringNode
  | NumberNode
  | BooleanNode
  | ColorNode
  | TransparentNode
  | Identifier
  | KeywordNode
  | BinaryNode
  | UnaryNode
  | CallNode
  | IndexNode
  | ListLiteralNode
  | DoNode;

/** Targets of assignment or list operations. */
export type LValue = Identifier | IndexNode;

// ----------------------------------------------------------------------------
//  Declarations
// ----------------------------------------------------------------------------
export interface UseNode extends Base {
  type: 'Use';
  path: string;
}

export interface UseObjectNode extends Base {
  type: 'UseObject';
  kind: 'object' | 'text';
  path: string;
}

export interface ProjectFieldNode extends Base {
  type: 'ProjectField';
  field: string;
  value: StringNode | NumberNode;
}

export interface ProjectNode extends Base {
  type: 'Project';
  fields: ProjectFieldNode[];
}

export interface SceneNode extends Base {
  type: 'Scene';
  name: string;
  body: SceneMember[];
}

export interface ObjectNode extends Base {
  type: 'Object';
  kind: string;
  name: string;
  body: ObjectMember[];
}

export interface PropertyNode extends Base {
  type: 'Property';
  name: string;
  value: Expr;
}

export interface BoxSizeNode extends Base {
  type: 'BoxSize';
  width: number;
  height: number;
}

export interface CenterNode extends Base {
  type: 'Center';
  x: number;
  y: number;
}

export interface CostumeNode extends Base {
  type: 'Costume';
  id: string;
  displayName: string | null;
  file: string;
  isDefault: boolean;
  width: number | null;
  height: number | null;
  forceId: string | null;
}

export interface SoundNode extends Base {
  type: 'Sound';
  id: string;
  displayName: string | null;
  file: string;
  duration: number | null;
  forceId: string | null;
}

export interface FunctionDeclNode extends Base {
  type: 'FunctionDecl';
  name: string;
  params: string[];
  booleanParams: string[];
  body: Stmt[];
}

export interface TableDeclNode extends Base {
  type: 'TableDecl';
  name: string;
  displayName: string | null;
  columns: Expr[];
  rows: Expr[][];
  charts: TableChartNode[];
}

/** Storage scope of a variable or list other than plain local. */
export type StorageScope = 'shared' | 'realtime' | 'store';

/** `visible` declarations start shown on stage. */
/** `chart line "제목" x 1 series 2, 3`: one chart of a table. */
export interface TableChartNode {
  kind: string;
  title: string | null;
  x: Expr | null;
  y: Expr | null;
  series: Expr[];
}

export interface VarDeclNode extends Base {
  type: 'VarDecl';
  name: string;
  displayName: string | null;
  scope: StorageScope | null;
  value: Expr;
  /** `from A to B` — entry's slide variable, shown with a slider on its box. */
  range: { min: Expr; max: Expr } | null;
  /** `visible` — the box stands on the stage from the start. */
  shown: boolean;
  /** `at X Y` — where the box stands; null leaves it to the runner. */
  at: { x: Expr; y: Expr } | null;
}

export interface ListDeclNode extends Base {
  type: 'ListDecl';
  name: string;
  displayName: string | null;
  scope: StorageScope | null;
  value: Expr;
  /** `visible` — the box stands on the stage from the start. */
  shown: boolean;
  /** `at X Y` — where the box stands; null leaves it to the runner. */
  at: { x: Expr; y: Expr } | null;
  /** `size W H` — how big the box is; null keeps entry's 100 by 120. */
  size: { width: Expr; height: Expr } | null;
}

// ----------------------------------------------------------------------------
//  Events
// ----------------------------------------------------------------------------
export type EventName =
  | 'start'
  | 'scene_start'
  | 'key'
  | 'key_up'
  | 'click'
  | 'click_up'
  | 'stage_click'
  | 'stage_click_up'
  | 'signal'
  | 'cloned';

export interface EventNode extends Base {
  type: 'Event';
  event: EventName;
  key?: string;
  signal?: string;
  body: Stmt[];
}

// ----------------------------------------------------------------------------
//  Statements
// ----------------------------------------------------------------------------
export interface IfNode extends Base {
  type: 'If';
  test: Expr;
  consequent: Stmt[];
  alternate: Stmt[] | null;
}

export interface RepeatNode extends Base {
  type: 'Repeat';
  count: Expr;
  body: Stmt[];
}

export interface WhileNode extends Base {
  type: 'While';
  test: Expr;
  body: Stmt[];
}

export interface UntilNode extends Base {
  type: 'Until';
  test: Expr;
  body: Stmt[];
}

export interface ForeverNode extends Base {
  type: 'Forever';
  body: Stmt[];
}

export interface WaitNode extends Base {
  type: 'Wait';
  value: Expr;
}

export interface ReturnNode extends Base {
  type: 'Return';
  value: Expr;
}

/** Statements with only a type and span. */
export type NullaryStatementType =
  | 'Break'
  | 'Continue'
  | 'Skip'
  | 'Restart'
  | 'StopDraw'
  | 'StopFill'
  | 'StopBgm'
  | 'StopTimer'
  | 'StopProject'
  | 'StartDraw'
  | 'StartFill'
  | 'StartTimer'
  | 'ResetSize'
  | 'ResetTimer'
  | 'DeleteClone'
  | 'DeleteClones'
  | 'Bounce'
  | 'Stamp';

export interface NullaryNode extends Base {
  type: NullaryStatementType;
}

export interface StopSoundNode extends Base {
  type: 'StopSound';
  target: string;
}

export interface StopNode extends Base {
  type: 'Stop';
  target: string;
}

export interface ClearNode extends Base {
  type: 'Clear';
  target: string;
}

export interface SendNode extends Base {
  type: 'Send';
  signal: Expr;
  wait: boolean;
  /** `send E now`: raised on the spot, without waiting. */
  now?: boolean;
}

export interface CloneNode extends Base {
  type: 'Clone';
  target: Expr | null;
}

export interface JumpNode extends Base {
  type: 'Jump';
  target: Expr | string;
}

export interface ForwardNode extends Base {
  type: 'Forward';
  distance: Expr;
  angle: Expr | null;
}

export interface MoveNode extends Base {
  type: 'Move';
  x: Expr;
  y: Expr;
  duration: Expr | null;
}

export interface GoNode extends Base {
  type: 'Go';
  x: Expr | null;
  y: Expr | null;
  target: Expr | null;
  duration: Expr | null;
}

export interface TurnNode extends Base {
  type: 'Turn' | 'Steer';
  angle: Expr;
  duration: Expr | null;
}

export interface LookNode extends Base {
  type: 'Look';
  target: Expr;
}

export interface ShowHideNode extends Base {
  type: 'Show' | 'Hide';
  target: Expr | null;
  seconds: Expr | null;
  chart: Expr | null;
}

export interface CostumeStepNode extends Base {
  type: 'CostumeStep';
  direction: string;
}

export interface SayNode extends Base {
  type: 'Say' | 'Think';
  message: Expr;
  duration: Expr | null;
}

export interface FlipNode extends Base {
  type: 'Flip';
  axis: string;
}

export interface OrderNode extends Base {
  type: 'Order';
  to: string;
}

export interface TextWriteNode extends Base {
  type: 'TextWrite';
  mode: string;
  value: Expr;
}

export interface PlayBgmNode extends Base {
  type: 'PlayBgm';
  name: Expr;
}

export interface PlaySoundNode extends Base {
  type: 'PlaySound';
  name: Expr;
  duration: Expr | null;
  from: Expr | null;
  to: Expr | null;
  wait: boolean;
}

export interface ReadNode extends Base {
  type: 'Read';
  value: Expr;
  wait: boolean;
}

export interface TtsSettingNode extends Base {
  type: 'TtsSetting';
  voice: StringNode;
  speed: StringNode;
  pitch: StringNode;
}

export interface ListAddNode extends Base {
  type: 'ListAdd';
  list: LValue;
  value: Expr;
}

export interface ListInsertNode extends Base {
  type: 'ListInsert';
  list: LValue;
  value: Expr;
  index: Expr;
}

export interface ListRemoveNode extends Base {
  type: 'ListRemove';
  list: LValue;
  index: Expr;
}

/** Direction a table grows or shrinks in. */
export type TableLine = 'row' | 'column';

export interface TableAddLineNode extends Base {
  type: 'TableAddLine' | 'TableInsertLine';
  table: LValue;
  line: TableLine;
  index: Expr | null;
}

export interface TableRemoveLineNode extends Base {
  type: 'TableRemoveLine';
  table: LValue;
  line: TableLine;
  index: Expr;
}

export interface TableSaveNode extends Base {
  type: 'TableSave';
  table: Expr;
}

/** `save` · `save async` — writes every `store` variable and list out. */
export interface StoreSaveNode extends Base {
  type: 'StoreSave';
  /** `async` — the work carries on without waiting for the write to land. */
  async: boolean;
}

export interface AskNode extends Base {
  type: 'Ask';
  question: Expr;
}

export interface ExpressionStatementNode extends Base {
  type: 'ExpressionStatement';
  expression: CallNode;
}

/** `do(문장, …)` as a statement: the statements packed into one block. */
export interface BundleNode extends Base {
  type: 'Bundle';
  body: Stmt[];
}

export interface AssignNode extends Base {
  type: 'Assign';
  operator: string;
  target: LValue;
  value: Expr;
}

export type Stmt =
  | IfNode
  | RepeatNode
  | WhileNode
  | UntilNode
  | ForeverNode
  | WaitNode
  | ReturnNode
  | NullaryNode
  | StopSoundNode
  | StopNode
  | ClearNode
  | SendNode
  | CloneNode
  | JumpNode
  | ForwardNode
  | MoveNode
  | GoNode
  | TurnNode
  | LookNode
  | ShowHideNode
  | CostumeStepNode
  | SayNode
  | FlipNode
  | OrderNode
  | TextWriteNode
  | PlayBgmNode
  | PlaySoundNode
  | ReadNode
  | TtsSettingNode
  | ListAddNode
  | ListInsertNode
  | ListRemoveNode
  | TableAddLineNode
  | TableRemoveLineNode
  | TableSaveNode
  | StoreSaveNode
  | AskNode
  | ExpressionStatementNode
  | BundleNode
  | AssignNode
  | VarDeclNode
  | ListDeclNode
  | FunctionDeclNode;

// ----------------------------------------------------------------------------
//  Containers
// ----------------------------------------------------------------------------
export type ObjectMember =
  | VarDeclNode
  | ListDeclNode
  | FunctionDeclNode
  | EventNode
  | UseNode
  | PropertyNode
  | BoxSizeNode
  | CenterNode
  | CostumeNode
  | SoundNode;

export type SceneMember = ObjectNode | UseObjectNode | UseNode | PropertyNode;

export type TopLevelItem =
  | ProjectNode
  | SceneNode
  | ObjectNode
  | FunctionDeclNode
  | UseObjectNode
  | UseNode
  | VarDeclNode
  | ListDeclNode
  | TableDeclNode;

export interface ProgramNode extends Base {
  type: 'Program';
  body: TopLevelItem[];
}

/** Every node type the visitor can produce. */
export type Node =
  | ProgramNode
  | TopLevelItem
  | SceneMember
  | ObjectMember
  | Stmt
  | Expr
  | ProjectFieldNode
  | EventNode;

/** What `parse` returns per start rule: Program, fragment members, or a single expression/statement node. */
export type ParseRoot = ProgramNode | SceneMember[] | ObjectMember[] | Stmt | Expr;

// ----------------------------------------------------------------------------
//  Diagnostics
// ----------------------------------------------------------------------------
/**
 * A problem in a source file found while parsing or validating.
 *
 * @example
 * const diag: Diagnostic = { line: 1, column: 1, offset: 0, message: "에러" };
 */
export interface Diagnostic {
  line: number;
  column: number;
  offset: number;
  message: string;
  file?: string;
  detail?: string | null;
}

/**
 * What `validate` reports for one program.
 *
 * @example
 * const result: ValidationResult = { errors: [], warnings: [] };
 */
export interface ValidationResult {
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

/**
 * Result of `parse`: the tree on success, plus diagnostics.
 *
 * @example
 * const result: ParseResult = { ok: true, ast: programNode, errors: [], warnings: [] };
 */
export interface ParseResult<T = ParseRoot> {
  ok: boolean;
  ast: T | null;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}
