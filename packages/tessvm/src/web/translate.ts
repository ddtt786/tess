/**
 * @fileoverview Translate block calls to Entry's papago endpoint, same-origin on the site and proxied
 * by `tessvm run`. Failures return '' so the block gives Entry's default answer.
 */
import type { Translator } from '../runtime/engine.ts';

const API = '/api/expansionBlock/papago/';
/** `apiType`: the papago engine Entry uses for translation. */
const ENGINE = 'n2mt';
/** Entry gives an api this long before it takes the default answer (`callApi`). */
const TIMEOUT_MS = 3000;

export class EntryTranslator implements Translator {
  /**
   * Always same-origin: the site answers it itself, and `tessvm run` hands the
   * same address to entry. A page that is neither has nothing there, which the
   * blocks read as an answer they did not get.
   */
  private async call(path: string, query: Record<string, string>): Promise<Record<string, unknown>> {
    try {
      const response = await fetch(`${API}${path}?${new URLSearchParams(query)}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return response.ok ? ((await response.json()) as Record<string, unknown>) : {};
    } catch {
      // Offline, refused, or slower than entry itself waits.
      return {};
    }
  }

  async translate(text: string, source: string, target: string): Promise<string> {
    const body = await this.call(`translate/${ENGINE}`, { text, source, target });
    return typeof body.translatedText === 'string' ? body.translatedText : '';
  }

  async detect(text: string): Promise<string> {
    const body = await this.call('dect/langs', { query: text });
    return typeof body.langCode === 'string' ? body.langCode : '';
  }
}
