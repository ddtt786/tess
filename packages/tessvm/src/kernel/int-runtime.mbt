///| Prelude of integer kernels: Int64 values within ±2^53; anything else traps.
///| Globals are f64 at 65536, list descriptors 32 bytes each at 131072.

extern "wasm" fn i32_load(offset : Int) -> Int =
  #|(func (param i32) (result i32) (i32.load (local.get 0)))

extern "wasm" fn i32_store(offset : Int, value : Int) =
  #|(func (param i32) (param i32) (i32.store (local.get 0) (local.get 1)))

extern "wasm" fn i64_load(offset : Int) -> Int64 =
  #|(func (param i32) (result i64) (i64.load (local.get 0)))

extern "wasm" fn i64_store(offset : Int, value : Int64) =
  #|(func (param i32) (param i64) (i64.store (local.get 0) (local.get 1)))

extern "wasm" fn f64_load(offset : Int) -> Double =
  #|(func (param i32) (result f64) (f64.load (local.get 0)))

extern "wasm" fn f64_store(offset : Int, value : Double) =
  #|(func (param i32) (param f64) (f64.store (local.get 0) (local.get 1)))

extern "wasm" fn trap() -> Int64 =
  #|(func (result i64) (unreachable))

extern "wasm" fn halt() =
  #|(func (unreachable))

///| Largest magnitude a double holds exactly.
const LIMIT : Int64 = 9007199254740992L

///| Dividends below this give the same floor and rounding through a double quotient.
const QLIMIT : Int64 = 1099511627776L

///| Rounds one loop may run before the host's own spin guard would act.
const SPIN : Int = 10000000

const GLOBALS : Int = 65536

const LISTS : Int = 131072

fn chk(x : Int64) -> Int64 {
  if (x + LIMIT).reinterpret_as_uint64() > (LIMIT + LIMIT).reinterpret_as_uint64() {
    trap()
  } else {
    x
  }
}

fn add(a : Int64, b : Int64) -> Int64 {
  chk(a + b)
}

fn sub(a : Int64, b : Int64) -> Int64 {
  chk(a - b)
}

///| Exact product. Two 32-bit operands cannot wrap; others go through `mul_big`.
fn mul(a : Int64, b : Int64) -> Int64 {
  if ((a + 2147483648L) | (b + 2147483648L)).reinterpret_as_uint64() > 4294967295UL {
    return mul_big(a, b)
  }
  chk(a * b)
}

///| A large operand is checked through the double product before the exact one.
fn mul_big(a : Int64, b : Int64) -> Int64 {
  if (a.to_double() * b.to_double()).abs() > 9007199254740992.0 {
    return trap()
  }
  chk(a * b)
}

fn gget(i : Int) -> Int64 {
  f64_load(GLOBALS + i * 8).to_int64()
}

fn gset(i : Int, v : Int64) -> Unit {
  f64_store(GLOBALS + i * 8, v.to_double())
}

fn list_base(k : Int) -> Int {
  i32_load(LISTS + k * 32)
}

fn list_len(k : Int) -> Int {
  i32_load(LISTS + k * 32 + 4)
}

fn list_wide(k : Int) -> Bool {
  i32_load(LISTS + k * 32 + 16) != 0
}

fn inr(length : Int, index : Int64) -> Bool {
  (index - 1L).reinterpret_as_uint64() < length.to_int64().reinterpret_as_uint64()
}

///| Keeps the written range and the largest magnitude the list holds.
fn mark(k : Int, j : Int, v : Int64) -> Unit {
  let d = LISTS + k * 32
  if j < i32_load(d + 8) {
    i32_store(d + 8, j)
  }
  if j > i32_load(d + 12) {
    i32_store(d + 12, j)
  }
  let m = v.abs()
  if m > i64_load(d + 24) {
    i64_store(d + 24, m)
  }
}

///| Largest magnitude list `k` holds.
fn list_mag(k : Int) -> Int64 {
  i64_load(LISTS + k * 32 + 24)
}

///| One-based read of 32-bit cells; any other index reads 0.
fn rd32(base : Int, length : Int, index : Int64) -> Int64 {
  if inr(length, index) {
    i32_load(base + (index.to_int() - 1) * 4).to_int64()
  } else {
    0L
  }
}

///| One-based write to 32-bit cells; other indexes write nothing. A value past
///| 32 bits asks the host to widen the list and run the call again.
fn wr32(k : Int, base : Int, length : Int, index : Int64, v : Int64) -> Unit {
  if inr(length, index) {
    if (v + 2147483648L).reinterpret_as_uint64() > 4294967295UL {
      i32_store(LISTS - 8, k + 1)
      halt()
    }
    let j = index.to_int()
    i32_store(base + (j - 1) * 4, v.to_int())
    mark(k, j, v)
  }
}

fn rd(base : Int, length : Int, wide : Bool, index : Int64) -> Int64 {
  if inr(length, index) {
    if wide {
      i64_load(base + (index.to_int() - 1) * 8)
    } else {
      i32_load(base + (index.to_int() - 1) * 4).to_int64()
    }
  } else {
    0L
  }
}

fn wr(k : Int, base : Int, length : Int, wide : Bool, index : Int64, v : Int64) -> Unit {
  if inr(length, index) {
    let j = index.to_int()
    if wide {
      i64_store(base + (j - 1) * 8, v)
    } else {
      if (v + 2147483648L).reinterpret_as_uint64() > 4294967295UL {
        i32_store(LISTS - 8, k + 1)
        halt()
      }
      i32_store(base + (j - 1) * 4, v.to_int())
    }
    mark(k, j, v)
  }
}

///| `Math.floor(a / b)` on doubles, which is exact while |a| < 2^53.
fn fdiv(a : Int64, b : Int64) -> Int64 {
  if b == 0L || a >= LIMIT || a <= -LIMIT {
    return trap()
  }
  let q = a / b
  if a % b != 0L && (a < 0L) != (b < 0L) {
    q - 1L
  } else {
    q
  }
}

///| `left - right * Math.floor(left / right)`.
fn fmod(a : Int64, b : Int64) -> Int64 {
  a - b * fdiv(a, b)
}

///| Javascript `%`: the sign follows the dividend; a zero divisor gives NaN.
fn tmod(a : Int64, b : Int64) -> Int64 {
  if b == 0L {
    return trap()
  }
  a % b
}

///| The quotient `divNum` hands over for whole operands; below 1e-3 it is rounded
///| to fixed places, which the integer forms do not follow.
fn ratio_ok(a : Int64, b : Int64) -> Unit {
  if b == 0L || a > QLIMIT || a < -QLIMIT {
    halt()
  }
  if a != 0L && b.abs() > a.abs() * 1000L {
    halt()
  }
}

fn floor_div(a : Int64, b : Int64) -> Int64 {
  ratio_ok(a, b)
  fdiv(a, b)
}

fn ceil_div(a : Int64, b : Int64) -> Int64 {
  ratio_ok(a, b)
  -fdiv(-a, b)
}

///| `Math.round(a / b)`: halves go up.
fn round_div(a : Int64, b : Int64) -> Int64 {
  ratio_ok(a, b)
  fdiv(2L * a + b, 2L * b)
}

///| Both sides are read before they are combined.
fn both_and(a : Bool, b : Bool) -> Bool {
  a && b
}

fn both_or(a : Bool, b : Bool) -> Bool {
  a || b
}
