import { evaluateProductModules } from './product-measurements.mjs';

/** Maps collected page and read-only chain evidence into the documented product modules. */
export function mapModules(input = {}) {
  return evaluateProductModules(input);
}
