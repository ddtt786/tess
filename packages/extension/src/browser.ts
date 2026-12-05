/**
 * @fileoverview The slice of the extension api this uses.
 *
 * Typed here rather than pulled from `@types/chrome` so the package keeps no
 * dependencies. Firefox exposes `browser` with promises and chrome's MV3
 * namespace returns promises too, so the same calls fit both.
 */

export interface StorageChange {
  newValue?: unknown;
  oldValue?: unknown;
}

export interface ExtensionApi {
  storage: {
    local: {
      get(defaults: Record<string, unknown>): Promise<Record<string, unknown>>;
      set(values: Record<string, unknown>): Promise<void>;
    };
    onChanged: {
      addListener(
        listener: (changes: Record<string, StorageChange>, area: string) => void,
      ): void;
    };
  };
  /** Toolbar button; absent where the browser has no action api. */
  action?: {
    setIcon(details: { path: Record<string, string> }): Promise<void>;
  };
  runtime: {
    getURL(path: string): string;
    onStartup?: { addListener(listener: () => void): void };
    onInstalled?: { addListener(listener: () => void): void };
    /** Chrome MV3 and Firefox both answer with a promise. */
    sendMessage?(message: unknown): Promise<unknown>;
    onMessage?: {
      addListener(
        listener: (
          message: unknown,
          sender: unknown,
          sendResponse: (response: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };
  };
}

const globals = globalThis as unknown as { browser?: ExtensionApi; chrome?: ExtensionApi };

export const api = (globals.browser ?? globals.chrome) as ExtensionApi;

export const ENABLED_KEY = 'enabled';
/** Whether a costume drawn as a vector is loaded as one. */
export const SVG_KEY = 'svg';
/** Whether the `아이디` block hides all but the first two letters. */
export const MASK_KEY = 'mask';
/** Whether the runner says which blocks it does not have yet. Off by default. */
export const NOTICE_KEY = 'notice';
/** Whether a work's like prompt is skipped. On by default. */
export const LIKES_KEY = 'skipLikes';

export interface Settings {
  enabled: boolean;
  svg: boolean;
  mask: boolean;
  notice: boolean;
  skipLikes: boolean;
}

/** On unless turned off, except the notice, which is off unless asked for. */
export async function readSettings(): Promise<Settings> {
  const stored = await api.storage.local.get({
    [ENABLED_KEY]: true,
    [SVG_KEY]: true,
    [MASK_KEY]: true,
    [NOTICE_KEY]: false,
    [LIKES_KEY]: true,
  });
  return {
    enabled: stored[ENABLED_KEY] !== false,
    svg: stored[SVG_KEY] !== false,
    mask: stored[MASK_KEY] !== false,
    notice: stored[NOTICE_KEY] === true,
    skipLikes: stored[LIKES_KEY] !== false,
  };
}

export async function write(key: string, value: boolean): Promise<void> {
  await api.storage.local.set({ [key]: value });
}
