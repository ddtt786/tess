/**
 * @fileoverview Entry point of @tess/player: local server that runs compiled Tess works in the browser.
 *
 * @note `debug-ui.ts` is served type-stripped to the browser, so it is not imported here.
 */
export { serveProject, findLocalRuntime, findPreactDir, debugUiSource, DEFAULT_PORT } from "./src/server.ts";
export type { RunningServer, ServeOptions } from "./src/server.ts";
export type { AssetRoutes } from "./src/asset-routes.ts";
export type { PlayerPageOptions } from "./src/template.ts";
export { assetRoutes, withServedAssets } from "./src/asset-routes.ts";
export { DEBUG_PANEL_STYLE } from "./src/debug-style.ts";
export {
  playerPage,
  THIRD_PARTY_SCRIPTS,
  THIRD_PARTY_STYLE,
  ENTRY_FONT_STYLES,
  RUNTIME_FILES,
  RUNTIME_STYLE,
  DEBUG_UI_PATH,
  PREACT_PATH,
} from "./src/template.ts";
