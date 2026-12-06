/**
 * Globals on the run page: the bridge between entryjs (untyped globals, called defensively)
 * and the Tess debug panel; `tess*` hooks are the contract between page and panel.
 */

/**
 * The entryjs runtime the debug panel reaches on the run page.
 *
 * @example
 * ```typescript
 * const currentState = Entry.engine.isState('run');
 * ```
 */
interface EntryRuntime {
  block?: Record<string, any>;
  container?: any;
  engine?: any;
  options?: any;
  scene?: any;
  stage?: any;
  variableContainer?: any;
  requestUpdate?: boolean;
  requestUpdateTwice?: boolean;
  [key: string]: any;
}

/**
 * Log item the run page passes to the panel's error tab.
 *
 * @example
 * ```typescript
 * const log: TessLogItem = { kind: '실행 오류', message: '변수를 찾을 수 없습니다.', time: Date.now() };
 * ```
 */
interface TessLogItem {
  kind: string;
  message: string;
  stack?: string;
  time: number;
}

declare global {
  /**
   * Global installed by entryjs; check it exists before use.
   *
   * @example
   * ```typescript
   * if (window.Entry) { console.log(Entry.options); }
   * ```
   */
  const Entry: EntryRuntime;

  /**
   * Preact `h` from the player server's path.
   *
   * @example
   * ```typescript
   * const element = h('div', { class: 'box' }, 'Hello');
   * ```
   */
  const h: (type: any, props: any, ...children: any[]) => any;
  /**
   * Preact `render` from the player server's path.
   *
   * @example
   * ```typescript
   * render(h(App, null), document.body);
   * ```
   */
  const render: (vnode: any, parent: Element) => void;

  interface Window {
    Entry?: EntryRuntime;
    EntryPaint?: any;
    EntrySoundEditor?: any;
    createjs?: any;

    /**
     * Block id -> source location, set by the page before the panel loads.
     *
     * @example
     * ```typescript
     * const sourcePos = window.tessSourceMap['block123'];
     * ```
     */
    tessSourceMap?: Record<string, any>;

    /**
     * The panel's only way to the runner; without it the panel attaches to `window.Entry`.
     * tessvm installs its adapter here before loading the panel (`packages/tessvm/src/web/debug.ts`).
     *
     * @example
     * ```typescript
     * window.tessRuntime = makeVmRuntime(handle);
     * ```
     */
    tessRuntime?: any;

    // --- installed by the run page, called by the debug panel ----------------------
    /**
     * Hands the panel a log callback, replaying logs that arrived before it was ready.
     *
     * @param receive log callback
     * @example
     * ```typescript
     * window.tessDebugSink((item) => console.log(item.message));
     * ```
     */
    tessDebugSink(receive: (item: TessLogItem) => void): void;
    /**
     * Reports a runtime error to the panel's error tab.
     *
     * @param kind error kind
     * @param error thrown value
     * @example
     * ```typescript
     * window.tessReportError('로딩 실패', new Error('파일을 찾을 수 없습니다.'));
     * ```
     */
    tessReportError(kind: string, error: unknown): void;

    // --- installed by the debug panel, called by the run page ----------------------
    /**
     * Wraps environment judgement blocks so they return values set in the panel.
     *
     * @example
     * ```typescript
     * window.tessPatchEnvironmentBlocks();
     * ```
     */
    tessPatchEnvironmentBlocks(): void;
    /**
     * Renders the panel for the just-loaded `project.json`.
     *
     * @param project Entry project data
     * @example
     * ```typescript
     * window.tessRenderProjectDebug(projectData);
     * ```
     */
    tessRenderProjectDebug(project: any): void;
    /**
     * Starts watching stage pointer moves and clicks for the pick tool.
     *
     * @example
     * ```typescript
     * window.tessWatchStagePicks();
     * ```
     */
    tessWatchStagePicks(): void;
    /**
     * Re-lays out the canvas after the panel width changes.
     *
     * @example
     * ```typescript
     * window.tessLayoutCanvas();
     * ```
     */
    tessLayoutCanvas(): void;
    /**
     * Opens the object owning a block in the panel and highlights the block.
     *
     * @param blockId block id
     * @example
     * ```typescript
     * window.tessHighlightBlock('block_42');
     * ```
     */
    tessHighlightBlock(blockId: string): void;
    /**
     * Selects an object in the panel, as if picked on stage.
     *
     * @param id object id
     * @example
     * ```typescript
     * window.tessSelectObjectById('object_1');
     * ```
     */
    tessSelectObjectById(id: string): void;
    /**
     * Every block by id, for the run page to find blocks.
     *
     * @example
     * ```typescript
     * const block = window.tessBlockDataById.get('block_42');
     * ```
     */
    tessBlockDataById: Map<string, any>;
    /**
     * Collects the ids of a block and all its param blocks recursively.
     *
     * @param node starting block
     * @param out id array (optional)
     * @returns block ids
     *
     * @example
     * ```typescript
     * const ids = window.tessCollectParamIds(myBlock);
     * ```
     */
    tessCollectParamIds(node: any, out?: string[]): string[];
    /**
     * Turns Entry's vague list index error into a message with list name and length, or `null` for other errors.
     *
     * @param reportedBlockId id of the failing block
     * @param error original error
     * @returns message or `null`
     *
     * @example
     * ```typescript
     * const msg = window.tessDescribeListIndexError('block_1', err);
     * if (msg) console.log(msg);
     * ```
     */
    tessDescribeListIndexError(reportedBlockId: string, error: any): string | null;
  }
}

export {};
