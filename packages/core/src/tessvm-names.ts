/**
 * @fileoverview Fixed Entry ids for tessvm's `$` names.
 *
 * Entry matches imported variables and signals by id: an object file whose
 * `$CLIPBOARD` carries the same id (and the same name and type) as the work's
 * own reuses it instead of adding `$CLIPBOARD(1)`. Works and the compat
 * template both use these ids.
 */

/** Global variable name -> fixed id. */
export const TESSVM_VARIABLE_IDS: Readonly<Record<string, string>> = {
  $TESSVM: 'tessvm-TESSVM',
  $CLIPBOARD: 'tessvm-CLIPBOARD',
  $CURSOR: 'tessvm-CURSOR',
  $MOUSE_LOCK: 'tessvm-MOUSE_LOCK',
  $M_LOCK: 'tessvm-M_LOCK',
  $MOUSE_BUTTONS: 'tessvm-MOUSE_BUTTONS',
  $M_BUTTONS: 'tessvm-M_BUTTONS',
  $DELTA_X: 'tessvm-DELTA_X',
  $DELTA_Y: 'tessvm-DELTA_Y',
  $SCROLL_X: 'tessvm-SCROLL_X',
  $SCROLL_Y: 'tessvm-SCROLL_Y',
};

/** Signal name -> fixed id. */
export const TESSVM_MESSAGE_IDS: Readonly<Record<string, string>> = {
  $SCROLL: 'tessvm-SCROLL',
};

export const tessvmVariableId = (name: string): string | null =>
  Object.hasOwn(TESSVM_VARIABLE_IDS, name) ? TESSVM_VARIABLE_IDS[name]! : null;
export const tessvmMessageId = (name: string): string | null =>
  Object.hasOwn(TESSVM_MESSAGE_IDS, name) ? TESSVM_MESSAGE_IDS[name]! : null;
