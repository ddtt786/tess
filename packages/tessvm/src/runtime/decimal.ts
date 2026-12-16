/**
 * @fileoverview Entry's decimal `+`·`-`·`*` on doubles. bignumber.js reads a number as the decimal
 * `String(x)` writes, D(x), and rounds the exact answer once, so the result is fl(D(a) op D(b)).
 */

/** Operands and result of the in-place forms: `addD()` sets `D[2]` to `D[0] + D[1]`. */
export const D = new Float64Array(3);

/** Residue D(x) - x found by `wideResidue`, and a bound on its error. */
const WIDE = new Float64Array(2);

const BITS = new Float64Array(1);
const WORDS = new Uint32Array(BITS.buffer);

/** `2 ** 27 + 1` — Dekker's splitting constant. */
const SPLIT = 134217729;

/** Integers up to here are written digit for digit, so D(x) = x. */
const TWO53 = 2 ** 53;

/** Relative bound on the rounding error of every term summed into the correction. */
const EPS = 2 ** -48;

/** Largest decimal shift; powers of ten past 10^22 are not doubles and carry a remainder. */
const SHIFT_MAX = 60;

/** fl(10^q), its Dekker halves, the remainder 10^q - fl(10^q), and fl(10^-q). */
const TEN = new Float64Array(SHIFT_MAX + 1);
const TEN_HI = new Float64Array(SHIFT_MAX + 1);
const TEN_LO = new Float64Array(SHIFT_MAX + 1);
const TEN_REST = new Float64Array(SHIFT_MAX + 1);
const INV = new Float64Array(SHIFT_MAX + 1);
/** Error bound of a residue found with a power of ten that is not a double. */
const INV_SLACK = new Float64Array(SHIFT_MAX + 1);

for (let q = 0; q <= SHIFT_MAX; q += 1) {
  const ten = Number(`1e${q}`);
  const split = SPLIT * ten;
  TEN[q] = ten;
  TEN_HI[q] = split - (split - ten);
  TEN_LO[q] = ten - TEN_HI[q]!;
  TEN_REST[q] = Number(10n ** BigInt(q) - BigInt(ten));
  INV[q] = Number(`1e-${q}`);
  INV_SLACK[q] = q > 22 ? 2 ** -44 * INV[q]! : 0;
}

/**
 * By biased exponent: floor(log10 x) for x below `DECADE_END`, one more from there. Exponents
 * no shift reaches hold a decade far out of range, which sends the operand to BigInt.
 */
const DECADE = new Int32Array(2048);
const DECADE_END = new Float64Array(2048);
/** Half the gap between neighbouring doubles, by biased exponent. */
const HALF_ULP = new Float64Array(2048);

/** The smallest double at or above 10^k. */
function decadeStart(k: number): number {
  const near = Number(`1e${k}`);
  if (k >= 0) {
    return near;
  }
  BITS[0] = near;
  const high = WORDS[1]!;
  const shift = ((high >>> 20) & 0x7ff) - 1075;
  const mantissa = BigInt(high & 0xfffff) * 4294967296n + BigInt(WORDS[0]!) + 4503599627370496n;
  return mantissa * 10n ** BigInt(-k) < 1n << BigInt(-shift) ? near + 2 ** shift : near;
}

for (let exponent = 0; exponent < 2048; exponent += 1) {
  const decade = Math.floor((exponent - 1023) * 0.30102999566398114);
  HALF_ULP[exponent] = 2 ** (exponent - 1076);
  if (exponent === 0 || exponent === 2047 || decade < 12 - SHIFT_MAX || decade > 15) {
    DECADE[exponent] = decade < 0 ? -1000 : 1000;
    DECADE_END[exponent] = Infinity;
  } else {
    DECADE[exponent] = decade;
    DECADE_END[exponent] = decadeStart(decade + 1);
  }
}

/** Bounds of the band where the half-gap test of `wideResidue` cannot tell. */
const LOW_EDGE = 1 - 2 ** -36;
const HIGH_EDGE = 1 + 2 ** -36;
/** Distance from one half within which a rounding past 10^22 counts as a tie. */
const TIE_EDGE = 2 ** -40;

/** Whether a rounding offset is a tie: exactly up to 10^22, within `TIE_EDGE` past it. */
function isTie(offset: number, q: number): boolean {
  if (q <= 22) {
    return offset === 0.5 || offset === -0.5;
  }
  const size = offset < 0 ? -offset : offset;
  return size - 0.5 < TIE_EDGE && 0.5 - size < TIE_EDGE;
}

/**
 * Whether the decimal `s` · 10^-q, `offset` grid steps from `ax`, reads back as `ax`:
 * 1 yes, 0 no, -1 too close to tell.
 */
function readsBack(s: number, offset: number, q: number, ax: number, halfUlp: number, pow2: boolean): number {
  if (q <= 22) {
    return s / TEN[q]! === ax ? 1 : 0;
  }
  if (pow2) {
    return -1;
  }
  const distance = offset < 0 ? -offset : offset;
  const bound = halfUlp * TEN[q]!;
  return distance < bound * LOW_EDGE ? 1 : distance > bound * HIGH_EDGE ? 0 : -1;
}

/**
 * Residue of `x` into `WIDE` over every shift up to `SHIFT_MAX`, with powers of ten past 10^22
 * carried as two doubles. False leaves the operation to BigInt.
 */
function wideResidue(x: number): boolean {
  const ax = x < 0 ? -x : x;
  BITS[0] = ax;
  const high = WORDS[1]!;
  const pow2 = (high & 0xfffff) === 0 && WORDS[0] === 0;
  const exponent = (high >>> 20) & 0x7ff;
  const shift = 14 - (ax >= DECADE_END[exponent]! ? DECADE[exponent]! + 1 : DECADE[exponent]!);
  if (shift < 0 || shift > SHIFT_MAX - 2) {
    return false;
  }
  const halfUlp = HALF_ULP[exponent]!;
  const split = SPLIT * ax;
  const xh = split - (split - ax);
  const xl = ax - xh;
  let alpha: number;
  // 15 digits. A tie is never inside: the half gap is under an eighth of a grid step.
  let q = shift;
  let y = ax * TEN[q]!;
  let yl = (((xh * TEN_HI[q]! - y) + xh * TEN_LO[q]! + xl * TEN_HI[q]!) + xl * TEN_LO[q]!) + ax * TEN_REST[q]!;
  let s = Math.floor(y + 0.5);
  let d = (y - s) + yl;
  let k = Math.round(d);
  s += k;
  d -= k;
  let read = isTie(d, q) ? 0 : readsBack(s, d, q, ax, halfUlp, pow2);
  if (read < 0) {
    return false;
  }
  if (read === 1) {
    alpha = -d * INV[q]!;
  } else {
    // 16 digits.
    q = shift + 1;
    y = ax * TEN[q]!;
    yl = (((xh * TEN_HI[q]! - y) + xh * TEN_LO[q]! + xl * TEN_HI[q]!) + xl * TEN_LO[q]!) + ax * TEN_REST[q]!;
    if (y >= TWO53) {
      const f = Math.round(yl) - yl;
      if (isTie(f, q)) {
        return false;
      }
      alpha = f * INV[q]!;
    } else {
      s = Math.floor(y + 0.5);
      d = (y - s) + yl;
      k = Math.round(d);
      s += k;
      d -= k;
      if (pow2) {
        return false;
      }
      if (isTie(d, q)) {
        if (halfUlp * TEN[q]! >= 0.5 * LOW_EDGE) {
          return false;
        }
        read = 0;
      } else {
        read = readsBack(s, d, q, ax, halfUlp, pow2);
      }
      if (read < 0) {
        return false;
      }
      if (read === 1) {
        alpha = -d * INV[q]!;
      } else {
        // 17 digits.
        q = shift + 2;
        y = ax * TEN[q]!;
        yl = (((xh * TEN_HI[q]! - y) + xh * TEN_LO[q]! + xl * TEN_HI[q]!) + xl * TEN_LO[q]!) + ax * TEN_REST[q]!;
        const f = Math.round(yl) - yl;
        if (isTie(f, q)) {
          return false;
        }
        alpha = f * INV[q]!;
      }
    }
  }
  WIDE[0] = x < 0 ? -alpha : alpha;
  WIDE[1] = INV_SLACK[q]!;
  return true;
}

/** D(x) as digits and a power of ten: D(x) = m · 10^k. */
function decimalOf(x: number): [bigint, number] {
  const text = String(x);
  const mark = text.indexOf('e');
  let digits = mark < 0 ? text : text.slice(0, mark);
  let power = mark < 0 ? 0 : Number(text.slice(mark + 1));
  const dot = digits.indexOf('.');
  if (dot >= 0) {
    power -= digits.length - dot - 1;
    digits = digits.slice(0, dot) + digits.slice(dot + 1);
  }
  return [BigInt(digits), power];
}

/** fl(D(a) + D(b)) in BigInt. */
function bigSum(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return a + b;
  }
  const [ma, ka] = decimalOf(a);
  const [mb, kb] = decimalOf(b);
  const k = ka < kb ? ka : kb;
  const total = ma * 10n ** BigInt(ka - k) + mb * 10n ** BigInt(kb - k);
  return total === 0n ? a + b : Number(`${total}e${k}`);
}

/** fl(D(a) · D(b)) in BigInt. */
function bigProduct(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === 0 || b === 0) {
    return a * b;
  }
  const [ma, ka] = decimalOf(a);
  const [mb, kb] = decimalOf(b);
  return Number(`${ma * mb}e${ka + kb}`);
}

/**
 * `D[2] = fl(D(D[0]) + D(D[1]))`, or the product. Each residue D(x) - x is worked out in line:
 * a call per operand would cost more than the rest of the operation.
 */
function operate(product: boolean): void {
  const a = D[0]!;
  const b = D[1]!;
  const r = product ? a * b : a + b;
  if (Number.isInteger(a) && Number.isInteger(b)) {
    D[2] = a <= TWO53 && a >= -TWO53 && b <= TWO53 && b >= -TWO53 ? r : product ? bigProduct(a, b) : bigSum(a, b);
    return;
  }
  if (a === 0 || b === 0 || (!product && r === 0)) {
    D[2] = r;
    return;
  }
  // Outside this range the two-product error may underflow.
  const size = r < 0 ? -r : r;
  if (product && !(size > 1e-280 && size < 1e280)) {
    D[2] = bigProduct(a, b);
    return;
  }
  // NaN marks a residue left to `wideResidue`.
  let alpha = 0;
  let alphaBound = 0;
  if (!Number.isInteger(a)) first: {
    const ax = a < 0 ? -a : a;
    BITS[0] = ax;
    const high = WORDS[1]!;
    const exponent = (high >>> 20) & 0x7ff;
    const shift = 14 - (ax >= DECADE_END[exponent]! ? DECADE[exponent]! + 1 : DECADE[exponent]!);
    if (shift < 0 || shift > 20) {
      alpha = NaN;
      break first;
    }
    const split = SPLIT * ax;
    const xh = split - (split - ax);
    const xl = ax - xh;
    // 15 digits: ax * 10^shift is s + d exactly; `s / ten === ax` is `Number` of the decimal.
    let ten = TEN[shift]!;
    let y = ax * ten;
    let yl = ((xh * TEN_HI[shift]! - y) + xh * TEN_LO[shift]! + xl * TEN_HI[shift]!) + xl * TEN_LO[shift]!;
    let s = Math.floor(y + 0.5);
    let d = (y - s) + yl;
    if (d > 0.5) {
      s += 1;
      d -= 1;
    } else if (d < -0.5) {
      s -= 1;
      d += 1;
    }
    if (d !== 0.5 && d !== -0.5 && s / ten === ax) {
      alpha = a < 0 ? d * INV[shift]! : -d * INV[shift]!;
      break first;
    }
    // 16 digits. From 2^53 up `y` is an integer and the grid is finer than the doubles.
    const q = shift + 1;
    ten = TEN[q]!;
    y = ax * ten;
    yl = ((xh * TEN_HI[q]! - y) + xh * TEN_LO[q]! + xl * TEN_HI[q]!) + xl * TEN_LO[q]!;
    if (y >= TWO53) {
      const f = Math.round(yl) - yl;
      alpha = f === 0.5 || f === -0.5 ? NaN : a < 0 ? -f * INV[q]! : f * INV[q]!;
      break first;
    }
    s = Math.floor(y + 0.5);
    d = (y - s) + yl;
    if (d > 0.5) {
      s += 1;
      d -= 1;
    } else if (d < -0.5) {
      s -= 1;
      d += 1;
    }
    const inside = s / ten === ax;
    // Below a power of two the gap halves, so the nearest decimal is not the only candidate.
    if (((high & 0xfffff) === 0 && WORDS[0] === 0) || ((d === 0.5 || d === -0.5) && inside)) {
      alpha = NaN;
      break first;
    }
    if (inside) {
      alpha = a < 0 ? d * INV[q]! : -d * INV[q]!;
      break first;
    }
    // 17 digits: the nearest one always reads back.
    const z = shift + 2;
    y = ax * TEN[z]!;
    yl = ((xh * TEN_HI[z]! - y) + xh * TEN_LO[z]! + xl * TEN_HI[z]!) + xl * TEN_LO[z]!;
    const f = Math.round(yl) - yl;
    alpha = f === 0.5 || f === -0.5 ? NaN : a < 0 ? -f * INV[z]! : f * INV[z]!;
  } else if (a > TWO53 || a < -TWO53) {
    alpha = NaN;
  }
  if (alpha !== alpha) {
    if (!wideResidue(a)) {
      D[2] = product ? bigProduct(a, b) : bigSum(a, b);
      return;
    }
    alpha = WIDE[0]!;
    alphaBound = WIDE[1]!;
  }
  let beta = 0;
  let betaBound = 0;
  if (!Number.isInteger(b)) second: {
    const ax = b < 0 ? -b : b;
    BITS[0] = ax;
    const high = WORDS[1]!;
    const exponent = (high >>> 20) & 0x7ff;
    const shift = 14 - (ax >= DECADE_END[exponent]! ? DECADE[exponent]! + 1 : DECADE[exponent]!);
    if (shift < 0 || shift > 20) {
      beta = NaN;
      break second;
    }
    const split = SPLIT * ax;
    const xh = split - (split - ax);
    const xl = ax - xh;
    // 15 digits: ax * 10^shift is s + d exactly; `s / ten === ax` is `Number` of the decimal.
    let ten = TEN[shift]!;
    let y = ax * ten;
    let yl = ((xh * TEN_HI[shift]! - y) + xh * TEN_LO[shift]! + xl * TEN_HI[shift]!) + xl * TEN_LO[shift]!;
    let s = Math.floor(y + 0.5);
    let d = (y - s) + yl;
    if (d > 0.5) {
      s += 1;
      d -= 1;
    } else if (d < -0.5) {
      s -= 1;
      d += 1;
    }
    if (d !== 0.5 && d !== -0.5 && s / ten === ax) {
      beta = b < 0 ? d * INV[shift]! : -d * INV[shift]!;
      break second;
    }
    // 16 digits. From 2^53 up `y` is an integer and the grid is finer than the doubles.
    const q = shift + 1;
    ten = TEN[q]!;
    y = ax * ten;
    yl = ((xh * TEN_HI[q]! - y) + xh * TEN_LO[q]! + xl * TEN_HI[q]!) + xl * TEN_LO[q]!;
    if (y >= TWO53) {
      const f = Math.round(yl) - yl;
      beta = f === 0.5 || f === -0.5 ? NaN : b < 0 ? -f * INV[q]! : f * INV[q]!;
      break second;
    }
    s = Math.floor(y + 0.5);
    d = (y - s) + yl;
    if (d > 0.5) {
      s += 1;
      d -= 1;
    } else if (d < -0.5) {
      s -= 1;
      d += 1;
    }
    const inside = s / ten === ax;
    // Below a power of two the gap halves, so the nearest decimal is not the only candidate.
    if (((high & 0xfffff) === 0 && WORDS[0] === 0) || ((d === 0.5 || d === -0.5) && inside)) {
      beta = NaN;
      break second;
    }
    if (inside) {
      beta = b < 0 ? d * INV[q]! : -d * INV[q]!;
      break second;
    }
    // 17 digits: the nearest one always reads back.
    const z = shift + 2;
    y = ax * TEN[z]!;
    yl = ((xh * TEN_HI[z]! - y) + xh * TEN_LO[z]! + xl * TEN_HI[z]!) + xl * TEN_LO[z]!;
    const f = Math.round(yl) - yl;
    beta = f === 0.5 || f === -0.5 ? NaN : b < 0 ? -f * INV[z]! : f * INV[z]!;
  } else if (b > TWO53 || b < -TWO53) {
    beta = NaN;
  }
  if (beta !== beta) {
    if (!wideResidue(b)) {
      D[2] = product ? bigProduct(a, b) : bigSum(a, b);
      return;
    }
    beta = WIDE[0]!;
    betaBound = WIDE[1]!;
  }
  // The rounding errors of the operation and both residues make up the correction; when its
  // error band rounds two ways, BigInt decides.
  if (!product) {
    const bv = r - a;
    const e = (a - (r - bv)) + (b - bv);
    const c = (e + alpha) + beta;
    const slack = EPS * (Math.abs(e) + Math.abs(alpha) + Math.abs(beta)) + alphaBound + betaBound;
    const low = r + (c - slack);
    D[2] = low === r + (c + slack) ? low : bigSum(a, b);
    return;
  }
  const ca = SPLIT * a;
  const ah = ca - (ca - a);
  const al = a - ah;
  const cb = SPLIT * b;
  const bh = cb - (cb - b);
  const bl = b - bh;
  const e = ((ah * bh - r) + ah * bl + al * bh) + al * bl;
  const t1 = a * beta;
  const t2 = b * alpha;
  const t3 = alpha * beta;
  const c = ((e + t1) + t2) + t3;
  const slack = EPS * (Math.abs(e) + Math.abs(t1) + Math.abs(t2)) + Math.abs(t3) +
    Math.abs(b) * alphaBound + Math.abs(a) * betaBound + alphaBound * betaBound;
  const low = r + (c - slack);
  D[2] = low === r + (c + slack) ? low : bigProduct(a, b);
}

/** `D[2] = fl(D(D[0]) + D(D[1]))`. */
export function addD(): void {
  operate(false);
}

/** `D[2] = fl(D(D[0]) - D(D[1]))`; overwrites `D[1]`. */
export function subD(): void {
  D[1] = -D[1]!;
  operate(false);
}

/** `D[2] = fl(D(D[0]) · D(D[1]))`. */
export function mulD(): void {
  operate(true);
}

/** `new BigNumber(a).plus(b).toNumber()`. */
export function addNum(a: number, b: number): number {
  D[0] = a;
  D[1] = b;
  operate(false);
  return D[2]!;
}

/** `new BigNumber(a).minus(b).toNumber()`. */
export function subNum(a: number, b: number): number {
  D[0] = a;
  D[1] = -b;
  operate(false);
  return D[2]!;
}

/** `new BigNumber(a).times(b).toNumber()`. */
export function mulNum(a: number, b: number): number {
  D[0] = a;
  D[1] = b;
  operate(true);
  return D[2]!;
}
