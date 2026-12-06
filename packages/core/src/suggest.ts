/**
 * @fileoverview Typo correction and nearest-name suggestions.
 */

/**
 * Damerau-Levenshtein distance; a transposition counts as one edit.
 *
 * @param a - first string
 * @param b - second string
 * @returns minimum edits
 *
 * @example
 * editDistance("length", "lenght"); // 1
 * editDistance("apple", "apply"); // 1
 */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const grid = Array.from({ length: rows }, (unused: unknown, i: number) => {
    const row = new Array(cols).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j < cols; j += 1) grid[0][j] = j;

  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      grid[i][j] = Math.min(
        grid[i - 1][j] + 1,
        grid[i][j - 1] + 1,
        grid[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        grid[i][j] = Math.min(grid[i][j], grid[i - 2][j - 2] + 1);
      }
    }
  }
  return grid[a.length][b.length];
}

/**
 * Maximum edits allowed for a length.
 *
 * @param length - reference length
 * @returns allowed edits
 *
 * @example
 * tolerance(3); // 1
 * tolerance(5); // 2
 * tolerance(10); // 3
 */
function tolerance(length: number): number {
  if (length <= 3) return 1;
  return length <= 8 ? 2 : 3;
}

/**
 * Closest candidate within tolerance, or null.
 *
 * @param name - name to look up
 * @param candidates - identifiers to compare
 * @returns closest name or null
 *
 * @example
 * nearestName("aple", ["apple", "banana"]); // "apple"
 * nearestName("xyz", ["apple", "banana"]); // null
 */
export function nearestName(name: string, candidates: Iterable<string>): string | null {
  if (!name) return null;
  const target = String(name).toLowerCase();
  const limit = tolerance(target.length);

  let best = null;
  let bestScore = Infinity;
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    const text = String(candidate);
    if (text === name) continue; 
    const score = editDistance(target, text.toLowerCase());
    if (score < bestScore) {
      bestScore = score;
      best = text;
    }
  }
  return bestScore <= limit ? best : null;
}

/**
 * Suggestion message for the closest name, or ''.
 *
 * @param name - name to look up
 * @param candidates - identifiers to compare
 * @returns suggestion or empty string
 *
 * @example
 * didYouMean("forwad", ["forward", "turn"]); // " 혹시 'forward' 인가요?"
 * didYouMean("xyz", ["forward", "turn"]); // ""
 */
export function didYouMean(name: string, candidates: Iterable<string>): string {
  const found = nearestName(name, candidates);
  return found ? ` 혹시 '${found}' 인가요?` : '';
}

/**
 * Suggestion for the closest name, or the given hint.
 *
 * @param name - name to look up
 * @param candidates - identifiers to compare
 * @param hint - message when nothing is close
 * @returns suggestion or hint
 *
 * @example
 * orHint("forwad", ["forward"], "새로 등록하세요."); // " 혹시 'forward' 인가요?"
 * orHint("xyz", ["forward"], "새로 등록하세요."); // " 새로 등록하세요."
 */
export function orHint(name: string, candidates: Iterable<string>, hint: string): string {
  const found = nearestName(name, candidates);
  return found ? ` 혹시 '${found}' 인가요?` : ` ${hint}`;
}
