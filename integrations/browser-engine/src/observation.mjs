import { CAPTURE } from "./dom-observation.mjs";
import { validSelector } from "./dom-selectors.mjs";
import { worldOf } from "./isolated-world.mjs";
import { ValueError, httpUrl, pageFn, pyDumps, releaseRemote, sha256 } from "./runtime.mjs";
import { TEMPLATES } from "./shared-page.mjs";

const SNAPSHOT = `() => (${CAPTURE})({retain:false}).state`;

export function snapshotOptions(args) {
  const detail = args.detail ?? "compact";
  const scope = args.scope ?? null;
  if (!["compact", "full"].includes(detail))
    throw new ValueError("Snapshot detail must be compact or full");
  if (scope !== null && !validSelector(scope))
    throw new ValueError("Provide a bounded CSS snapshot scope");
  const options = { detail, scope };
  if (args.view !== undefined && args.view !== null) {
    if (!["outline", "controls", "text"].includes(args.view))
      throw new ValueError("view must be outline, controls or text");
    options.view = args.view;
  }
  if (args.query !== undefined && args.query !== null) {
    const query = args.query;
    const role = args.role ?? null;
    if (typeof query !== "string" || !/[\p{L}\p{N}]/u.test(query) || query.length > 300)
      throw new ValueError("find query must contain 1–300 characters");
    if (
      role !== null &&
      ![
        "button",
        "link",
        "textbox",
        "combobox",
        "menuitem",
        "option",
        "tab",
        "checkbox",
        "radio",
      ].includes(role)
    )
      throw new ValueError("Unsupported target role");
    Object.assign(options, { query: query.trim(), targetRole: role });
  }
  return options;
}

const frames = (page) =>
  page
    .frames()
    .filter((frame) => frame !== page.mainFrame())
    .map((frame) => ({ url: frame.url() }));
const checkUrl = (page) => {
  if (page.url() !== "about:blank") httpUrl(page.url());
};

export async function capture(page, options = null) {
  checkUrl(page);
  const guard = await worldOf(page).evaluateHandle(pageFn(CAPTURE), {
    retain: true,
    ...(options || {}),
  });
  try {
    const result = await guard.evaluate((g) => g.state);
    result.frames = frames(page);
    return [result, sha256(pyDumps(result, { sortKeys: true })), guard];
  } catch (error) {
    await releaseRemote(guard.dispose());
    throw error;
  }
}

export class TargetMismatch extends ValueError {}
export class PrivateField extends ValueError {}

export async function validateDocument(guard, documentOnly = false) {
  let unchanged;
  try {
    unchanged = await guard.evaluate(
      (g, only) => (only ? g.currentDocument() : g.sameDocument()),
      documentOnly,
    );
  } catch {
    unchanged = false;
  }
  if (!unchanged) throw new TargetMismatch("Page changed; read a fresh snapshot before executing");
}

export async function matchesObserved(
  guard,
  selector,
  { scroll = false, publication = false } = {},
) {
  try {
    return await guard.evaluate(
      (g, a) => {
        let found;
        try {
          found = document.querySelectorAll(a.selector);
        } catch {
          return false;
        }
        return (
          found.length === 1 &&
          (a.scroll ? g.matchesScroll(found[0]) : g.actionMatches(found[0], a.publication))
        );
      },
      { selector, scroll, publication },
    );
  } catch {
    return false;
  }
}

export async function observedTarget(
  page,
  guard,
  selector,
  { scroll = false, publication = false } = {},
) {
  if (!validSelector(selector))
    throw new ValueError("Provide a CSS selector of 1–16384 characters");
  const loc = page.locator(selector);
  if ((await loc.count()) !== 1)
    throw new TargetMismatch("Target missing or ambiguous; read a fresh snapshot before executing");
  let element = null;
  try {
    element = await loc.elementHandle({ timeout: 1500 });
  } catch {
    element = null;
  }
  if (element === null || !(await matchesObserved(guard, selector, { scroll, publication }))) {
    if (element !== null) await releaseRemote(element.dispose());
    throw new TargetMismatch(
      "Target changed or was not observed; read a fresh snapshot before executing",
    );
  }
  return element;
}

export const SELECTOR_OF = TEMPLATES.selector;

export async function validateTarget(
  page,
  guard,
  selector,
  { scroll = false, publication = false } = {},
) {
  const element = await observedTarget(page, guard, selector, { scroll, publication });
  await releaseRemote(element.dispose());
}

export async function observe(page) {
  checkUrl(page);
  const result = await worldOf(page).evaluate(pageFn(SNAPSHOT));
  result.frames = frames(page);
  return [result, sha256(pyDumps(result, { sortKeys: true }))];
}
