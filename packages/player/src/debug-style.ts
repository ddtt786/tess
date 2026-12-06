/** Debug panel styles, shared by the Entry runner page and the tessvm run page. */

/** Every CSS rule of the debug panel, inserted into a `<style>` as is. */
export const DEBUG_PANEL_STYLE = `
  /* Width taken by the panel; the debug UI sets it when the panel opens or closes. */
  :root { --debug-panel-width: 0px; }

  .debug-toggle-btn {
    font-size: 13px; border: 1px solid #0003; background: none; border-radius: 6px;
    padding: 3px 9px; cursor: pointer; color: inherit;
  }
  .debug-toggle-btn .badge { margin-left: 4px; }
  .badge {
    display: inline-block; min-width: 15px; padding: 0 4px; border-radius: 8px;
    background: #e5484d; color: #fff; font-size: 11px; line-height: 16px; text-align: center;
  }
  #debug-panel {
    position: fixed; top: 0; right: 0; bottom: 0; width: min(420px, 90vw);
    background: #fff; color: #16181d; box-shadow: -2px 0 12px #0003;
    transform: translateX(100%); transition: transform .15s ease-out;
    display: flex; flex-direction: column; z-index: 1000;
  }
  #debug-panel.open { transform: translateX(0); }
  @media (prefers-color-scheme: dark) { #debug-panel { background: #1c1f26; color: #e8eaee; } }
  #debug-resize-handle {
    position: absolute; top: 0; left: -5px; width: 9px; height: 100%; cursor: col-resize; z-index: 1001;
  }
  #debug-resize-handle:hover, #debug-resize-handle.dragging { background: #4f80ff33; }
  /*
   * The panel also snaps to zero width when shrunk fully. Only the handle remains at the right edge
   * of the screen, and dragging it out opens the panel (unlike close ×, it does not disappear).
   */
  #debug-panel.collapsed { box-shadow: none; overflow: visible; }
  #debug-panel.collapsed > :not(#debug-resize-handle) { display: none; }
  #debug-panel.collapsed > #debug-resize-handle { width: 11px; left: -11px; background: #4f80ff33; }
  .debug-header { display: flex; align-items: center; padding: 12px 16px; border-bottom: 1px solid #0002; flex: none; }
  .debug-header h2 { font-size: 15px; margin: 0; }
  .debug-header button { border: none; background: none; font-size: 18px; cursor: pointer; color: inherit; line-height: 1; }
  /* The pick button sits at the right end of the header, followed by close. */
  .debug-header .debug-inspect { margin-left: auto; }
  .debug-header #debug-close { padding-left: 10px; }
  .debug-inspect {
    display: flex; align-items: center; padding: 3px 5px; border-radius: 5px; opacity: .65;
  }
  .debug-inspect:hover { opacity: 1; background: #4f80ff22; }
  .debug-inspect.active { opacity: 1; color: #4f80ff; background: #4f80ff22; }
  /* With the tool on, the cursor aims at pick targets on the stage. */
  .debug-inspecting, .debug-inspecting canvas { cursor: crosshair !important; }
  .debug-section {
    position: relative; border-bottom: 1px solid #0001; padding: 10px 16px 14px;
    flex: 0 0 auto; box-sizing: border-box;
    display: flex; flex-direction: column; overflow: hidden;
  }
  /* Only the content scrolls; a scrolling section would clip its handle when collapsed. */
  .debug-section-body { flex: 1 1 auto; min-height: 0; overflow: auto; }
  .debug-section-last { flex: 1 1 auto; min-height: 120px; }
  /*
   * Shrunk fully, the pane snaps to zero height. The handle stays in place, and dragging it out
   * snaps the pane open.
   */
  .debug-section.collapsed { padding: 0; overflow: visible; border-bottom-color: #4f80ff66; }
  .debug-section.collapsed > h3, .debug-section.collapsed > .debug-section-body { display: none; }
  /*
   * Collapsed sections hang the handle below. Above, it would sit outside the collapsed section's box
   * and be clipped by .debug-panelbody's overflow:hidden.
   */
  .debug-section.collapsed > .debug-vresize {
    top: 0; bottom: auto; height: 9px; background: #4f80ff26;
  }
  .debug-section.collapsed > .debug-vresize:hover { background: #4f80ff55; }
  /* Drag the bottom edge of a section to resize its height. */
  .debug-vresize {
    position: absolute; left: 0; right: 0; bottom: 0; height: 7px; cursor: row-resize; z-index: 2;
  }
  .debug-vresize:hover { background: #4f80ff33; }
  .debug-section h3 { font-size: 12px; margin: 0 0 8px; text-transform: uppercase; letter-spacing: .03em; opacity: .6; }
  .debug-empty { opacity: .5; font-size: 13px; margin: 4px 0; }
  .error-item { font-size: 12px; margin-bottom: 6px; border: 1px solid #e5484d55; border-radius: 6px; padding: 4px 8px; }
  .error-item summary { cursor: pointer; color: #e5484d; word-break: break-word; }
  .error-item pre { white-space: pre-wrap; word-break: break-word; font-size: 11px; opacity: .8; margin: 6px 0 0; }
  .debug-scene-title {
    display: flex; align-items: center; gap: 8px;
    font-size: 13px; font-weight: 600; margin: 8px 0 2px;
  }
  .debug-scene-go { margin-left: auto; font-weight: 400; }
  .debug-object-list { list-style: none; margin: 0; padding: 0; }
  .debug-object-btn {
    display: block; width: 100%; text-align: left; padding: 3px 6px; margin: 1px 0; border-radius: 4px;
    border: none; background: none; color: inherit; font-size: 13px; cursor: pointer;
  }
  .debug-object-btn:hover, .debug-object-btn.active { background: #4f80ff22; }
  #block-tree ul { list-style: none; margin: 0; padding-left: 14px; border-left: 1px dashed #0002; }
  #block-tree > .debug-thread > ul { padding-left: 0; border-left: none; }
  .debug-thread-label { font-size: 11px; opacity: .55; margin: 10px 0 2px; }
  .block-type { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .block-param { margin-left: 4px; }
  .block-highlight > .block-type { background: #e5484d; color: #fff; padding: 1px 5px; border-radius: 4px; }
  .block-highlight-child > .block-type { background: #e5484d33; padding: 1px 5px; border-radius: 4px; }

  /* --- Debug panel: tabs --- */
  .debug-tabs { display: flex; flex: none; border-bottom: 1px solid #0002; padding: 0 8px; gap: 2px; }
  .debug-tab {
    border: none; background: none; color: inherit; cursor: pointer;
    font-size: 13px; padding: 8px 10px; border-bottom: 2px solid transparent; opacity: .6;
  }
  .debug-tab:hover { opacity: .9; }
  .debug-tab[aria-selected="true"] { opacity: 1; font-weight: 600; border-bottom-color: #4f80ff; }
  .debug-tab .badge { margin-left: 4px; }
  .debug-panelbody { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .debug-panelbody[hidden] { display: none; }


  /* --- Run tab --- */
  .debug-run-state { font-size: 13px; margin: 0 0 10px; }
  .debug-run-state .dot {
    display: inline-block; width: 8px; height: 8px; border-radius: 50%;
    background: #8a8f98; margin-right: 6px; vertical-align: 1px;
  }
  .debug-run-state.state-run .dot { background: #30a46c; }
  .debug-run-state.state-pause .dot { background: #f5a524; }
  .debug-run-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
  .debug-run-buttons button {
    flex: 1 1 auto; min-width: 84px; font-size: 13px; padding: 7px 10px; cursor: pointer;
    border: 1px solid #0003; border-radius: 6px; background: none; color: inherit;
  }
  .debug-run-buttons button:hover:not(:disabled) { background: #4f80ff22; }
  .debug-run-buttons button:disabled { opacity: .4; cursor: default; }
  .debug-field { display: flex; align-items: center; gap: 8px; margin: 7px 0; font-size: 13px; }
  .debug-field label { flex: 1 1 auto; }
  .debug-field select { font: inherit; font-size: 12px; padding: 3px 6px; border-radius: 5px;
                        border: 1px solid #0003; background: none; color: inherit; }
  .debug-field select option { color: initial; }
  .debug-field-input { font: inherit; font-size: 12px; padding: 3px 6px; border-radius: 5px;
                       border: 1px solid #0003; background: none; color: inherit; width: 132px; }
  .debug-field-input::placeholder { color: inherit; opacity: .4; }
  .debug-note { font-size: 12px; opacity: .55; margin: 8px 0 0; line-height: 1.6; }
  /* Indicator that the pick tool is on. */
  .debug-pick-hint {
    border-left: 2px solid transparent; padding-left: 8px; margin-left: -10px;
    transition: opacity .12s, border-color .12s, color .12s;
  }
  .debug-pick-hint.active {
    opacity: 1; color: #4f80ff; border-left-color: #4f80ff; font-weight: 600;
  }

  /* --- Data tab --- */
  .debug-rows { list-style: none; margin: 0; padding: 0; font-size: 13px; }
  /*
   * Applies only to direct children; flex on expanded list items and function block trees would lay
   * items beside the name and blocks in a row.
   */
  .debug-rows > li { display: flex; align-items: baseline; gap: 8px; padding: 3px 0; border-bottom: 1px solid #0001; }
  /* Setting display would override the default hidden (display:none) style. */
  .debug-rows > li[hidden] { display: none; }
  /* Expanded content goes on the row below the name, never beside it. */
  .debug-rows > li.debug-items-row { display: block; border-bottom: none; padding: 0; }
  .debug-rows .key { flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .debug-rows .val {
    margin-left: auto; text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px; overflow-wrap: anywhere; max-width: 60%;
  }
  .debug-rows .tag { font-size: 11px; opacity: .5; }
  .debug-send-btn {
    margin-left: auto; font-size: 11px; padding: 1px 8px; border-radius: 999px;
    border: 1px solid #0003; background: none; color: inherit; cursor: pointer;
  }
  .debug-send-btn:hover { background: #4f80ff22; }

  /* Click-to-edit fields (variables, list items, object coordinates). */
  .debug-edit {
    margin-left: auto; text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px; overflow-wrap: anywhere; max-width: 60%;
    border: 1px solid transparent; border-radius: 4px; background: none; color: inherit;
    cursor: text; padding: 1px 5px;
    /* Empty values must stay clickable; without text the width would be 0. */
    min-width: 3.5em; min-height: 18px;
  }
  .debug-edit:hover { border-color: #0003; background: #4f80ff11; }
  .debug-edit.empty { opacity: .4; font-style: italic; }
  .debug-edit-input {
    margin-left: auto; width: 55%; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px; text-align: right; padding: 1px 5px; border-radius: 4px;
    border: 1px solid #4f80ff; background: none; color: inherit;
  }

  /* Choice fields (costume, rotation method). */
  .debug-select {
    margin-left: auto; flex: none; font: inherit; font-size: 12px; max-width: 60%;
    padding: 1px 4px; border-radius: 4px; border: 1px solid #0003; background: none; color: inherit;
  }
  .debug-select option { color: initial; }
  /* Toggle fields (visibility, variable visibility). */
  .debug-toggle {
    flex: none; margin-left: 8px; font-size: 11px; line-height: 1; padding: 3px 9px;
    border-radius: 999px; border: 1px solid #0003; background: none; color: inherit;
    cursor: pointer; opacity: .45;
  }
  .debug-toggle.on { opacity: 1; border-color: #4f80ff88; background: #4f80ff1a; }
  .debug-toggle:hover { background: #4f80ff22; }

  /* Expandable rows (lists, functions). */
  .debug-list-head { display: flex; align-items: baseline; gap: 8px; }
  .debug-expand {
    border: none; background: none; color: inherit; font: inherit; cursor: pointer;
    padding: 0; text-align: left;
  }
  .debug-expand::before { content: '▸'; display: inline-block; width: 12px; opacity: .5; }
  .debug-expand.open::before { content: '▾'; }
  .debug-expand:hover { color: #4f80ff; }
  /* Scrolls here so 100 items do not take over the panel. */
  .debug-list-items { max-height: 190px; overflow: auto; margin: 4px 0 8px 12px; }
  .debug-list-ol { list-style: none; margin: 0; padding: 0; }
  .debug-list-ol > li { display: flex; align-items: center; gap: 6px; padding: 1px 0; }
  .debug-list-index { flex: none; font-size: 11px; opacity: .45; min-width: 22px; text-align: right; }
  /* Item values use the remaining width; pushed right, long items would show only a few characters. */
  .debug-list-ol .debug-edit,
  .debug-list-ol .debug-edit-input {
    flex: 1 1 auto; width: auto; max-width: none; margin-left: 0; text-align: left; min-width: 0;
  }
  .debug-list-ol .debug-mini-btn { flex: none; }
  .debug-mini-btn {
    font-size: 11px; line-height: 1; padding: 3px 7px; border-radius: 5px;
    border: 1px solid #0003; background: none; color: inherit; cursor: pointer;
  }
  .debug-mini-btn:hover { background: #4f80ff22; }
  .debug-add-btn { margin: 0 0 6px; }
  .debug-func-code { font-size: 12px; }
  .debug-func-code ul { list-style: none; margin: 0; padding-left: 12px; border-left: 1px dashed #0002; }
  .debug-func-code > ul { padding-left: 0; border-left: none; }

  /* --- Object info --- */
  #object-info .key { opacity: .7; }
  #object-info .val { margin-left: auto; text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
`;
