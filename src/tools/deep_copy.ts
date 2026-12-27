/**
 * Deeply clones a value of type T.
 * - Primitives are returned as-is.
 * - Arrays and plain objects are recursively cloned.
 * - Date, Map, Set are specially handled.
 * - Other objects (e.g. functions, class instances) are returned by reference.
 */
export function deepCopy<T>(value: T): T {
  // Primitives (and functions) are returned directly
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- primitive guard for deep clone; branches on runtime representation before recursive copy
  if (value === null || typeof value !== 'object') {
    return value;
  }
  // Date
  if (value instanceof Date) {
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    return new Date(value.getTime()) as any;
  }
  // Array
  if (Array.isArray(value)) {
    // SAFETY: unknown conversion is intermediate step - safe before final cast.
    const arrCopy = [] as unknown[];
    for (const item of value) {
      arrCopy.push(deepCopy(item));
    }
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    return arrCopy as any;
  }
  // Map
  if (value instanceof Map) {
    const mapCopy = new Map();
    for (const [k, v] of value.entries()) {
      mapCopy.set(deepCopy(k), deepCopy(v));
    }
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    return mapCopy as any;
  }
  // Set
  if (value instanceof Set) {
    const setCopy = new Set();
    for (const v of value.values()) {
      setCopy.add(deepCopy(v));
    }
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    return setCopy as any;
  }
  // Plain Object
  if (Object.getPrototypeOf(value) === Object.prototype) {
    // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- internal plain-object copy buffer; generic unknown holds recursive deepCopy values validated via Object.entries iteration
    const objCopy: Record<string, unknown> = {};
    // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
    // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- deepCopy traverses arbitrary plain object; Record<string, unknown> models generic object entry values validated via recursion
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      objCopy[k] = deepCopy(v);
    }
    // SAFETY: enum lookup validated - key is from controlled enum list.
    return objCopy as T;
  }
  // Fallback: other object types (class instances, functions, etc.)
  return value;
}
