import { validSelector } from "./dom-selectors.mjs";
import { worldOf } from "./isolated-world.mjs";
import { ValueError } from "./runtime.mjs";
import { pageFunctions } from "./shared-page.mjs";
import { DOCUMENT } from "./workflow-knowledge.mjs";

export const INSPECT = pageFunctions(DOCUMENT).inspect;

export async function inspectDom(page, args) {
  const selector = args.selector;
  const ancestors = args.ancestors ?? 0;
  if (!validSelector(selector))
    throw new ValueError("inspect requires a bounded CSS selector from the observed page");
  if (!Number.isInteger(ancestors) || ancestors < 0 || ancestors > 6)
    throw new ValueError("inspect ancestors must be 0–6");
  return worldOf(page).evaluate(INSPECT, { selector, ancestors });
}
