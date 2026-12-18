import { checkChallenge } from "./challenges.mjs";
import { validSelector } from "./dom-selectors.mjs";
import {
  SELECTOR_OF,
  capture,
  matchesObserved,
  observedTarget,
  snapshotOptions,
  validateDocument,
} from "./observation.mjs";
import { ValueError, checkpoint, monotonic, releaseRemote, sleep } from "./runtime.mjs";
import { scrollContainer } from "./scrolling.mjs";

export const FIND_ROLES = {
  find_click: "button",
  find_fill: "textbox",
  find_select: "combobox",
  find_check: "checkbox",
  find_text: null,
};
export const findRole = (step) => step.role ?? FIND_ROLES[step.op];

export class DiscoveryNeedsObservation extends ValueError {
  constructor(scrolls, observations, reason = "not_found") {
    super(`Discovery ${reason} (${scrolls} scrolls); nothing clicked`);
    this.name = "DiscoveryNeedsObservation";
    Object.assign(this, { reason, scrolls, observations, completed: [], step: 0 });
  }
}

const isNumber = (v) => typeof v === "number" && Number.isFinite(v);

export function validateNavigation(step, cloud = false) {
  const op = step.op;
  if (cloud)
    throw new ValueError("Discovery/visual batch steps require a local conversation observation");
  if (op in FIND_ROLES) {
    snapshotOptions({ query: step.query ?? "", role: findRole(step) });
    if ("optional" in step && typeof step.optional !== "boolean")
      throw new ValueError("optional must be boolean");
    const container = step.container;
    if (container !== undefined && container !== null && !validSelector(container))
      throw new ValueError("Provide an observed scroll container selector");
    const count = step.maxScrolls ?? (container ? 4 : 0);
    if (!Number.isInteger(count) || count < 0 || count > 8 || (count && !container))
      throw new ValueError("maxScrolls must be 0–8; scrolling requires an observed container");
    const delta = step.deltaY ?? 600;
    if (!Number.isInteger(delta) || Math.abs(delta) < 1 || Math.abs(delta) > 4000)
      throw new ValueError("find step deltaY must be a nonzero integer within -4000–4000");
  } else if (op === "click_point") {
    if (["x", "y"].some((k) => !isNumber(step[k]) || step[k] < 0 || step[k] > 20000))
      throw new ValueError("Provide finite image-pixel x/y from the current screen observation");
  }
}

export async function seekTarget(page, guard, step, hint = null) {
  if (!guard) throw new ValueError("find steps require a conversation snapshot");
  const deadline = monotonic() + (step.timeoutMs ?? 10000) / 1000;
  let container = null;
  let count = 0;
  let observations = 0;
  const limit = step.maxScrolls ?? (step.container ? 4 : 0);
  let nextScroll = monotonic() + (hint?.earlyScroll ? 0 : 0.6);
  const options = snapshotOptions({
    query: step.query,
    role: findRole(step),
    scope: step.container ?? null,
  });
  try {
    if (step.container) {
      if (!(await matchesObserved(guard, step.container, { scroll: true })))
        throw new ValueError(
          "Target changed or was not observed; read a fresh snapshot before executing",
        );
      container = step.container;
    }
    for (;;) {
      checkpoint();
      await validateDocument(guard);
      await checkChallenge(page);
      if (container !== null && !(await matchesObserved(guard, container, { scroll: true }))) {
        throw new ValueError("Scroll container changed; inspect before continuing");
      }
      const [state, , fresh] = await capture(page, options);
      observations += 1;
      try {
        const lookup = state.lookup;
        if (lookup.truncated || lookup.exactCount > 1)
          throw new DiscoveryNeedsObservation(
            count,
            observations,
            lookup.truncated ? "truncated" : "ambiguous",
          );
        if (lookup.selected) {
          const element = await observedTarget(page, fresh, lookup.selected);
          return [
            element,
            {
              selector: lookup.selected,
              scrolls: count,
              observations,
              learnedHintUsed: Boolean(hint),
            },
          ];
        }
      } finally {
        await releaseRemote(fresh.dispose());
      }
      const t = monotonic();
      if (t >= deadline) throw new DiscoveryNeedsObservation(count, observations);
      if (container !== null && count < limit && t >= nextScroll) {
        await scrollContainer(page, container, { deltaY: step.deltaY ?? 600 });
        count += 1;
        nextScroll = monotonic() + 0.6;
      }
      await sleep(Math.min(0.15, Math.max(0, deadline - monotonic())));
    }
  } finally {
  }
}

const POINT_SELECTOR = `(g,p)=>{const e=g.screenPoint(p);return e?(${SELECTOR_OF})(e):null}`;
export async function pointTarget(page, guard, step) {
  if (!guard) throw new ValueError("click_point needs a fresh screen revision");
  await validateDocument(guard);
  const point = await guard.evaluate((g, p) => g.screenCoordinates(p), { x: step.x, y: step.y });
  if (point === null || point === undefined)
    throw new ValueError("Screenshot target requires a current screen and in-image coordinates");
  const moved = () =>
    new ValueError(
      "Screenshot target moved, changed, was obscured or was not observed; take a fresh screen",
    );
  let selector = null;
  try {
    selector = await guard.evaluate(POINT_SELECTOR, point);
  } catch {
    selector = null;
  }
  if (!selector) throw moved();
  const loc = page.locator(selector);
  if ((await loc.count()) !== 1) throw moved();
  const element = await loc.elementHandle({ timeout: 1500 }).catch(() => null);
  const same =
    element !== null &&
    (await guard
      .evaluate(
        (g, a) => {
          let found;
          try {
            found = document.querySelectorAll(a.selector);
          } catch {
            return false;
          }
          return found.length === 1 && found[0] === g.screenPoint(a.point);
        },
        { selector, point },
      )
      .catch(() => false));
  if (!same) {
    if (element !== null) await releaseRemote(element.dispose());
    throw moved();
  }
  return [element, point, selector];
}
