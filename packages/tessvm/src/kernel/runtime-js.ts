/**
 * @fileoverview JavaScript backing for kernels: `runtime.mbt` on one `Float64Array`, sharing
 * `runtime/cast.ts` arithmetic; slots are fixed at compile time (`cells[i]`).
 */
import * as cast from '../runtime/cast.ts';
import { BAIL_SLOT } from './plan.ts';

/** What the generated javascript is handed as `R`. */
export interface KernelOps {
  ld(slot: number): number;
  st(slot: number, value: number): void;
  ld_item(base: number, length: number, index: number): number;
  st_item(base: number, length: number, index: number, value: number): void;
  ld_tail(base: number, length: number, index: number): number;
  add_num(a: number, b: number, ta: number, tb: number): number;
  sub_num(a: number, b: number, ta: number, tb: number): number;
  mul_num(a: number, b: number, ta: number, tb: number): number;
  div_num(a: number, b: number): number;
  math_op(value: number, op: number): number;
  quotient(left: number, right: number, remainder: boolean): number;
  to_num(value: number): number;
  truthy(value: number): boolean;
  js_bool(value: number): boolean;
  both(a: boolean, b: boolean, isAnd: boolean): boolean;
  bail(): void;
  float_point(value: number): number;
}

/** `calc_operation` operators in the order `plan.ts` numbers them. */
const MATH_OPS = [
  'square', 'factorial', 'root', 'log', 'ln', 'asin', 'acos', 'atan',
  'sin', 'cos', 'tan', 'unnatural', 'abs', 'floor', 'ceil', 'round',
];

const SQRT3 = Math.sqrt(3);
const HALF_SQRT2 = Math.SQRT1_2;

/** The whole turns entry answers from a table rather than from the library. */
const TRIG: Record<string, Record<number, number>> = {
  sin: {
    0: 0, 30: 0.5, 45: HALF_SQRT2, 60: SQRT3 / 2, 90: 1, 120: SQRT3 / 2,
    135: HALF_SQRT2, 150: 0.5, 180: 0, 210: -0.5, 225: -HALF_SQRT2,
    240: -SQRT3 / 2, 270: -1, 300: -SQRT3 / 2, 315: -HALF_SQRT2, 330: -0.5, 360: 0,
  },
  cos: {
    0: 1, 30: SQRT3 / 2, 45: HALF_SQRT2, 60: 0.5, 90: 0, 120: -0.5, 135: -HALF_SQRT2,
    150: -SQRT3 / 2, 180: -1, 210: -SQRT3 / 2, 225: -HALF_SQRT2, 240: -0.5, 270: 0,
    300: 0.5, 315: HALF_SQRT2, 330: SQRT3 / 2, 360: 1,
  },
  tan: {
    0: 0, 30: SQRT3 / 3, 45: 1, 60: SQRT3, 90: Infinity, 120: -SQRT3, 135: -1,
    150: -SQRT3 / 3, 180: 0, 210: SQRT3 / 3, 225: 1, 240: SQRT3, 270: -Infinity,
    300: -SQRT3, 315: -1, 330: -SQRT3 / 3, 360: 0,
  },
};

function preciseTrig(degrees: number, operator: 'sin' | 'cos' | 'tan'): number {
  const angle = degrees % 360;
  const table = TRIG[operator]!;
  if (Object.prototype.hasOwnProperty.call(table, angle)) {
    return table[angle]!;
  }
  return Math[operator]((angle * Math.PI) / 180);
}

function factorial(n: number): number {
  let result = 1;
  for (let at = 2; at <= n; at += 1) {
    result *= at;
  }
  return result;
}

/**
 * Builds the helper set the generated javascript reads its world through. `exact` takes the
 * fast-path decimal operators, which need no counted tails.
 */
export function kernelOps(cells: Float64Array, exact = false): KernelOps {
  const decimal = cast.exactArithmetic;
  const item = (base: number, length: number, index: number): number =>
    index !== Math.trunc(index) || index < 1 || index > length
      ? 0
      : cells[base + index - 1]!;
  return {
    ld: (slot) => cells[slot]!,
    st: (slot, value) => {
      cells[slot] = value;
    },
    ld_item: item,
    st_item: (base, length, index, value) => {
      if (index === Math.trunc(index) && index >= 1 && index <= length) {
        cells[base + index - 1] = value;
      }
    },
    ld_tail: item,
    add_num: exact ? (a, b) => decimal.addNum(a, b) : cast.addNumWith,
    sub_num: exact ? (a, b) => decimal.subNum(a, b) : cast.subNumWith,
    mul_num: exact ? (a, b) => decimal.mulNum(a, b) : cast.mulNumWith,
    div_num: cast.divNum,
    math_op: (value, op) => {
      switch (MATH_OPS[op]) {
        case 'square': return value * value;
        case 'factorial': return factorial(value);
        case 'root': return Math.sqrt(value);
        case 'log': return Math.log(value) / Math.LN10;
        case 'ln': return Math.log(value);
        case 'asin': return (Math.asin(value) * 180) / Math.PI;
        case 'acos': return (Math.acos(value) * 180) / Math.PI;
        case 'atan': return (Math.atan(value) * 180) / Math.PI;
        case 'sin': return preciseTrig(value, 'sin');
        case 'cos': return preciseTrig(value, 'cos');
        case 'tan': return preciseTrig(value, 'tan');
        case 'unnatural': {
          const fraction = (exact ? decimal : cast).subNum(value, Math.floor(value));
          return value < 0 && fraction !== 0 ? 1 - fraction : fraction;
        }
        case 'abs': return Math.abs(value);
        case 'floor': return Math.floor(value);
        case 'ceil': return Math.ceil(value);
        default: return Math.round(value);
      }
    },
    quotient: (left, right, remainder) => {
      const share = Math.floor(left / right);
      return remainder ? left - right * share : share;
    },
    to_num: (value) => value || 0,
    truthy: (value) => cast.bool(value),
    js_bool: (value) => Boolean(value),
    both: (a, b, isAnd) => (isAnd ? a && b : a || b),
    bail: () => {
      cells[BAIL_SLOT] = 1;
    },
    float_point: (value) => {
      const source = String(value);
      const dot = source.indexOf('.');
      return dot === -1 ? 0 : Math.min(source.length - dot - 1, 20);
    },
  };
}
