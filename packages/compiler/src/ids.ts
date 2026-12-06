/** Entry-style ids: 4 lowercase alphanumerics, seeded for reproducible output. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * Seed from a string via 32-bit FNV-1a.
 *
 * @param text source string
 * @returns 32-bit seed
 * @example
 * ```typescript
 * const seed = seedFrom('my_scene_name');
 * ```
 */
export function seedFrom(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Issues unique 4-character ids and remembers used ones.
 *
 * @example
 * ```typescript
 * const getNewId = createIdFactory();
 * const id1 = getNewId(); // 'a1b2'
 * getNewId.reserve('c3d4');
 * const isUsed = getNewId.has('c3d4'); // true
 * ```
 */
export interface IdFactory {
  (): string;
  reserve(id: string): void;
  has(id: string): boolean;
}

/**
 * Returns a factory of unique 4-character ids.
 *
 * @param seed initial seed (default 0)
 * @returns `IdFactory`
 * @example
 * ```typescript
 * const generateId = createIdFactory(12345);
 * const newId = generateId();
 * ```
 */
export function createIdFactory(seed = 0): IdFactory {
  let state = (seed || 0x9e3779b9) >>> 0;
  const used = new Set<string>();

  // mulberry32
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const next = (() => {
    for (;;) {
      let id = '';
      for (let i = 0; i < 4; i += 1) id += ALPHABET[Math.floor(random() * ALPHABET.length)];
      if (!used.has(id)) {
        used.add(id);
        return id;
      }
    }
  }) as IdFactory;

  next.reserve = (id: string) => { used.add(id); };
  next.has = (id: string) => used.has(id);
  return next;
}
