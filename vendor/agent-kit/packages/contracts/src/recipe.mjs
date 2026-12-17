// Reusable procedure ("recipe") format shared by hosts.
//
// A recipe is a verified sequence of steps with the user's values removed. Each
// value-carrying step keeps a named slot (`param`); the caller supplies the values
// every time the recipe is reused. Recipes are data, never evaluated code, and they
// never authorize an action by themselves: hosts still run their normal guards.
const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const SENSITIVE = /password|secret|token|authorization|cookie|@|https?:\/\//iu;
const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const codePoints = value => [...value].length;

export function createRecipeFormat({ops, valueFields = {}, finalOp, requires = () => true, textFields = [], minSteps = 2, maxSteps = 24, maxText = 160}) {
  const allowed = new Set(ops);
  // Normalize a verified batch into a value-free recipe, or null if it is not reusable.
  function normalize(steps) {
    if (!Array.isArray(steps) || steps.length < minSteps || steps.length > maxSteps) return null;
    if (!steps.every(isPlain) || steps.at(-1).op !== finalOp || !steps.some(s => requires(String(s.op)))) return null;
    const plan = [];
    for (const [index, original] of steps.entries()) {
      if (!allowed.has(original.op)) return null;
      const step = {...original};
      const field = has(valueFields, step.op) ? valueFields[step.op] : null;
      if (field) {
        delete step[field];
        if (!has(step, 'param')) step.param = `p${index}`;
        if (typeof step.param !== 'string' || !NAME.test(step.param)) return null;
      } else if (has(step, 'param')) {
        return null;
      }
      for (const key of textFields) {
        const value = step[key];
        if (value !== undefined && value !== null && (typeof value !== 'string' || !value.trim() || codePoints(value) > maxText || SENSITIVE.test(value))) return null;
      }
      plan.push(step);
    }
    // Keep conditions and bounds: a different verification is a different recipe.
    return JSON.parse(JSON.stringify(plan));
  }
  const parameters = plan => plan.filter(step => has(step, 'param')).map(step => step.param);
  // Steps with the caller's values filled in, or null unless params match the slots exactly.
  function fill(plan, params = {}) {
    const needed = parameters(plan);
    if (!isPlain(params ?? {})) return null;
    const given = Object.keys(params ?? {});
    if (given.length !== needed.length || !needed.every(name => has(params, name) && typeof params[name] === 'string')) return null;
    return plan.map(step => {
      if (!has(step, 'param')) return step;
      const {param, ...rest} = step;
      return {...rest, [valueFields[step.op]]: params[param]};
    });
  }
  return {normalize, parameters, fill};
}

// Browser batches: query-targeted steps that end in a verifying assert. Typed text and
// chosen options become params; clicks, waits and checks keep their bounded values.
export const BROWSER_RECIPE = createRecipeFormat({
  ops: ['find_click', 'find_fill', 'find_select', 'find_check', 'wait', 'assert'],
  valueFields: {find_fill: 'text', find_select: 'value'},
  finalOp: 'assert',
  requires: op => op.startsWith('find_'),
  textFields: ['query', 'text', 'selector', 'container'],
});
