/**
 * Helper functions the compiler injects into Entry works. Entry can only change size by an amount
 * and reports one mixed size, so these measure each axis by stretching one and inverting the result,
 * then set the exact width/height ratio.
 */

import {
  STORE_FLAG_VARIABLE,
  STORE_SAVE_ASYNC_FUNCTION,
  STORE_SAVE_FUNCTION,
  isStoreFlag,
  saveFunctionKind,
} from '@tess/core';
import type { Context } from './context.ts';
import type {
  CompiledFunction, EntryBlock, EntryParam, EntryVariable, FuncLocalVariable,
} from './types.ts';

const MEASURE = 100000;
const AXES: Record<string, { setter: string; probe: string; label: string }> = {
  scale_x: { setter: 'WIDTH', probe: 'HEIGHT', label: '[Tess] 가로 비율 정하기' },
  scale_y: { setter: 'HEIGHT', probe: 'WIDTH', label: '[Tess] 세로 비율 정하기' },
};

/**
 * Creates (or reuses) the Entry function that sets an object's width or height ratio:
 * `[Tess] 가로 비율 정하기 (비율) (원래 배율)`, where `비율` is the target % (100 = original) and
 * `원래 배율` the object's initial scale.
 *
 * @param property `scale_x` or `scale_y`
 * @param ctx compile context
 * @returns created or cached runtime function
 *
 * @example
 * const setterFunc = requireScaleSetter("scale_x", ctx);
 */
export function requireScaleSetter(property: string, ctx: Context): CompiledFunction {
  const existing = ctx.runtimeFunctions.get(property);
  if (existing) return existing;

  const axis = AXES[property];
  const id = ctx.newId();
  const params = ['비율', '원래 배율'];
  const paramTypes = new Map(params.map((name) => [name, `stringParam_${ctx.newId()}`]));

  // Locals hold the measurements (per call, so clones are safe).
  const locals: Record<string, string> = {};
  const localVariables: FuncLocalVariable[] = ['현재 크기', '지금 축', '원래 크기', '원래 축'].map((name) => {
    const variable = { id: `${id}_${ctx.newId()}`, name, value: 0 };
    locals[name] = variable.id;
    return variable;
  });

  const size = () => ctx.block('coordinate_object', [null, 'self', null, 'size']);
  const local = (name: string) => ctx.block('get_func_variable', [locals[name]!, null]);
  const setLocal = (name: string, value: EntryParam) => ctx.block('set_func_variable', [locals[name]!, value, null]);
  const param = (name: string) => ctx.block(paramTypes.get(name)!, []);
  const number = (value: number) => ctx.number(value);
  const calc = (left: EntryParam, operator: string, right: EntryParam) => ctx.block('calc_basic', [left, operator, right]);
  const stretch = (dimension: string, value: EntryParam) => ctx.block('stretch_scale_size', [dimension, value, null]);

  //  axis = 2 × base size × (current size − base size) × 0.00001
  const measured = (baseline: string) => calc(
    calc(calc(number(2), 'MULTI', local(baseline)), 'MULTI', calc(size(), 'MINUS', local(baseline))),
    'MULTI',
    number(1 / MEASURE),
  );

  const body = [
    // 1. Measure the axis to keep, as it is now.
    setLocal('현재 크기', size()),
    stretch(axis.probe, number(MEASURE)),
    setLocal('지금 축', measured('현재 크기')),

    // 2. Reset to the original size and measure the same axis (scale from the argument).
    ctx.block('reset_scale_size', [null]),
    setLocal('원래 크기', size()),
    stretch(axis.probe, number(MEASURE)),
    setLocal('원래 축', measured('원래 크기')),
    ctx.block('reset_scale_size', [null]),

    // 3. Restore the kept axis (setting size moves both axes by the same ratio).
    ctx.block('set_scale_size', [
      calc(calc(size(), 'MULTI', local('지금 축')), 'DIVIDE', local('원래 축')),
      null,
    ]),

    // 4. Fit the target axis to the ratio.
    //    amount = size × (ratio × original axis / (100 × original scale × current axis) − 1)
    stretch(axis.setter, calc(
      size(),
      'MULTI',
      calc(
        calc(
          calc(param('비율'), 'MULTI', local('원래 축')),
          'DIVIDE',
          calc(calc(number(100), 'MULTI', param('원래 배율')), 'MULTI', local('지금 축')),
        ),
        'MINUS',
        number(1),
      ),
    )),
  ];

  const field = ctx.block('function_field_label', [
    axis.label,
    params.reduceRight<EntryParam>(
      (next, name) => ctx.block('function_field_string', [ctx.block(paramTypes.get(name)!, []), next]),
      null,
    ),
  ]);

  const create = ctx.block('function_create', [field, null], [body]);
  create.x = 50;
  create.y = 30;

  const fn = {
    id,
    name: axis.label,
    generated: true,
    type: 'normal',
    params,
    paramTypes,
    isValue: false,
    localVariables,
    content: [[create]],
  };
  ctx.functions.push(fn);
  ctx.runtimeFunctions.set(property, fn);
  return fn;
}


// ---------------------------------------------------------------------------
//  Power refinement
// ---------------------------------------------------------------------------

/**
 * Creates the function that corrects float error in powers with repeating-decimal exponents
 * (e.g. 1/3) using Entry's ln and one Newton-Raphson step: `y ← y × (1 + p·ln x − ln y)`,
 * taking error from ~1e-6 to ~1e-13. A separate function avoids doubling the block count.
 *
 * @param ctx compile context
 * @returns power refinement function
 *
 * @example
 * const powerRefiner = requirePowerRefiner(ctx);
 */
export function requirePowerRefiner(ctx: Context): CompiledFunction {
  const existing = ctx.runtimeFunctions.get('power');
  if (existing) return existing;

  const id = ctx.newId();
  const params = ['어림값', '밑', '지수'];
  const paramTypes = new Map(params.map((name) => [name, `stringParam_${ctx.newId()}`]));
  const param = (name: string) => ctx.block(paramTypes.get(name)!, []);
  const calc = (left: EntryParam, operator: string, right: EntryParam) => ctx.block('calc_basic', [left, operator, right]);
  const ln = (value: EntryParam) => ctx.block('calc_operation', [null, value, null, 'ln']);

  //  estimate × (1 + exponent × ln(base) − ln(estimate))
  const refined = calc(
    param('어림값'),
    'MULTI',
    calc(
      calc(ctx.number(1), 'PLUS', calc(param('지수'), 'MULTI', ln(param('밑')))),
      'MINUS',
      ln(param('어림값')),
    ),
  );

  const field = ctx.block('function_field_label', [
    '[Tess] 거듭제곱 다듬기',
    params.reduceRight<EntryParam>(
      (next, name) => ctx.block('function_field_string', [ctx.block(paramTypes.get(name)!, []), next]),
      null,
    ),
  ]);

  const create = ctx.block('function_create_value', [field, null, null, refined], [[]]);
  create.x = 50;
  create.y = 30;

  const fn = {
    id,
    name: '[Tess] 거듭제곱 다듬기',
    generated: true,
    type: 'value',
    params,
    paramTypes,
    isValue: true,
    localVariables: [],
    content: [[create]],
  };
  ctx.functions.push(fn);
  ctx.runtimeFunctions.set('power', fn);
  return fn;
}


// ---------------------------------------------------------------------------
//  Save (Entry Save Manager)
// ---------------------------------------------------------------------------

/**
 * Creates the empty function `save` / `save async` calls. The save manager intercepts calls to
 * `@저장` (waits) and `@비동기저장` (does not), so only an empty function and its call are emitted;
 * without the extension the call does nothing.
 *
 * @param async whether the save does not wait
 * @param ctx compile context
 * @returns created or existing save function
 */
export function requireSaveFunction(async: boolean, ctx: Context): CompiledFunction {
  const key = async ? 'save-async' : 'save';
  const cached = ctx.runtimeFunctions.get(key);
  if (cached) return cached;

  const name = async ? STORE_SAVE_ASYNC_FUNCTION : STORE_SAVE_FUNCTION;
  // Calls the work's own function when it already has one (e.g. decompiled works).
  const declared = ctx.functions.find(
    (fn) => fn.name === name || saveFunctionKind(fn.name) === (async ? 'async' : 'wait'),
  );
  if (declared) {
    ctx.runtimeFunctions.set(key, declared);
    return declared;
  }

  const id = ctx.newId();
  const create = ctx.block('function_create', [
    ctx.block('function_field_label', [name, null]),
    null,
  ], [[]]);
  create.x = 50;
  create.y = 30;

  const fn: CompiledFunction = {
    id,
    name,
    generated: true,
    type: 'normal',
    params: [],
    paramTypes: new Map(),
    isValue: false,
    localVariables: [],
    content: [[create]],
  };
  ctx.functions.push(fn);
  ctx.runtimeFunctions.set(key, fn);
  return fn;
}

/**
 * Creates the `@확장프로그램` variable `can_save` reads; the save manager sets it to 1,
 * otherwise it keeps the saved 0.
 *
 * @param ctx compile context
 * @returns created or existing variable
 */
export function requireStoreFlag(ctx: Context): EntryVariable {
  const existing = ctx.variables.find(
    (variable) => isStoreFlag(String(variable.name ?? '')) && variable.object === null,
  );
  if (existing) return existing;
  const variable: EntryVariable = {
    name: STORE_FLAG_VARIABLE,
    id: ctx.newId(),
    visible: false,
    value: 0,
    variableType: 'variable',
    isCloud: false,
    isRealTime: false,
    cloudDate: false,
    object: null,
    x: 0,
    y: 0,
  };
  ctx.variables.push(variable);
  return variable;
}
