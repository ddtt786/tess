/**
 * @fileoverview Entry's `/api/expansionBlock/…` for the weather, festival, disaster alert and
 * guideline blocks: same-origin on the site, proxied by `tessvm run`.
 */
import type { ExpansionApi } from '../runtime/expansion.ts';

/** Entry's `callApi` gives up after this long. */
const TIMEOUT_MS = 3000;

export class EntryExpansionApi implements ExpansionApi {
  async get(path: string): Promise<unknown> {
    const response = await fetch(path, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // `callApi` treats any status from 400 up as a failure.
    if (response.status >= 400) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response.json();
  }
}
