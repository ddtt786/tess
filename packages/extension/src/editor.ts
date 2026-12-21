/**
 * @fileoverview Content script for Entry's editor (/ws).
 *
 * Loads the page-world script that adds the tessvm compat button. Nothing
 * else in the editor is changed.
 */
import { api } from './browser.ts';

function inject(): void {
  const script = document.createElement('script');
  script.type = 'module';
  script.src = api.runtime.getURL('page/editor.js');
  (document.head ?? document.documentElement).append(script);
}

inject();
