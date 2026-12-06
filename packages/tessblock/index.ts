/**
 * @fileoverview Entry point of @tess/tessblock: a Blockly editor that writes Tess source and runs it on tessvm.
 */
export * from './src/model/types.ts';
export * from './src/model/store.ts';
export * from './src/blocks/spec.ts';
export { installBlocks, TOOLBOX, flyoutFor } from './src/blocks/registry.ts';
export { tessTheme, CATEGORY_COLOURS, CATEGORY_LABELS, CATEGORY_ORDER } from './src/blocks/theme.ts';
export { tess, workspaceScripts } from './src/codegen/generator.ts';
export { buildSource } from './src/codegen/project.ts';
export { build, start, stop } from './src/runtime/run.ts';
export { App } from './src/ui/App.tsx';
