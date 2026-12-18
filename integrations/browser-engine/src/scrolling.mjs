import { worldOf } from "./isolated-world.mjs";
import { ValueError } from "./runtime.mjs";
import { EMPTY } from "./shared-page.mjs";
export const SCROLLABLE = EMPTY.scrollable;
export const SCROLL = EMPTY.scroll;

export function validateScroll(step) {
  const values = [step.deltaX ?? 0, step.deltaY ?? 0];
  if (values.some((v) => !Number.isInteger(v) || v < -4000 || v > 4000) || !values.some(Boolean)) {
    throw new ValueError(
      "scroll needs deltaX/deltaY integers within -4000–4000 and a nonzero movement",
    );
  }
}

const SCROLL_BY_SELECTOR = `(a)=>{let found;try{found=document.querySelectorAll(a.selector)}catch{found=[]}if(found.length!==1)throw new Error("Scroll container missing or ambiguous; inspect again");return (${SCROLL})(found[0],a.delta)}`;
export async function scrollContainer(page, selector, step) {
  return worldOf(page).evaluate(SCROLL_BY_SELECTOR, {
    selector,
    delta: { deltaX: step.deltaX ?? 0, deltaY: step.deltaY ?? 0 },
  });
}
