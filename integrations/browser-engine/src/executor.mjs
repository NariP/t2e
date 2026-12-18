import {
  DiscoveryNeedsObservation,
  FIND_ROLES,
  pointTarget,
  seekTarget,
  validateNavigation,
} from "./batch-navigation.mjs";
import { checkChallenge } from "./challenges.mjs";
import { validSelector } from "./dom-selectors.mjs";
import { PrivateField, TargetMismatch, observedTarget, validateDocument } from "./observation.mjs";
import { describeTarget } from "./procedure-trace.mjs";
import { guardRegularAction } from "./publication.mjs";
import { ValueError, checkpoint, expectContainText, releaseRemote } from "./runtime.mjs";
import { scrollContainer, validateScroll } from "./scrolling.mjs";

export const READ_OPS = new Set(["text", "wait", "assert"]);
export const FIND_OPS = new Set(Object.keys(FIND_ROLES));
export const NAV_OPS = new Set([...FIND_OPS, "click_point", "screenshot"]);
export const OPS = new Set([
  ...NAV_OPS,
  ...READ_OPS,
  "click",
  "fill",
  "select",
  "check",
  "press",
  "upload",
  "choose_files",
  "scroll",
]);
export const MAX_STEPS = 40;
export const MAX_WRITES = 24;

export const baseOp = (op) => (FIND_OPS.has(op) ? op.slice(5) : op);
const allowedFields = (s, fields) => Object.keys(s).every((k) => fields.has(k));

export function validateValues(s, index, op) {
  if (["fill", "assert"].includes(op) && (typeof s.text !== "string" || s.text.length > 12000)) {
    throw new ValueError(
      `Invalid ${s.op} step ${index}: provide text as a string (up to 12000 characters), not value. No steps ran.`,
    );
  }
  if (op === "select" && (typeof s.value !== "string" || s.value.length > 12000)) {
    throw new ValueError(
      `Invalid ${s.op} step ${index}: provide value as the observed option value string, not text. No steps ran.`,
    );
  }
  if (op === "check" && typeof s.checked !== "boolean")
    throw new ValueError("checked must be boolean");
}

const timeoutOk = (s) => {
  const t = s.timeoutMs ?? 10000;
  return typeof t === "number" && t >= 100 && t <= 20000;
};

export function validateSteps(steps, cloud = false) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS)
    throw new ValueError(`Provide 1–${MAX_STEPS} steps`);
  if (
    steps.filter(
      (s) =>
        s && typeof s === "object" && !READ_OPS.has(baseOp(s.op)) && baseOp(s.op) !== "screenshot",
    ).length > MAX_WRITES
  ) {
    throw new ValueError(
      `A batch may change the page at most ${MAX_WRITES} times; split the work at a checkpoint`,
    );
  }
  steps.forEach((s, index) => {
    if (!s || typeof s !== "object" || Array.isArray(s) || !OPS.has(s.op)) {
      throw new ValueError(
        `Invalid execute step ${index}: use {"op":"click|fill|select|check|press|scroll|upload|choose_files|wait|text|assert|find_click|find_fill|find_select|find_check|find_text|click_point|screenshot",...}, not type/action. fill/assert use text; select uses value. No steps ran; correct this request instead of guessing another format.`,
      );
    }
    if (NAV_OPS.has(s.op)) {
      validateNavigation(s, cloud);
      const valueFields =
        { find_fill: ["text"], find_select: ["value"], find_check: ["checked"] }[s.op] ?? [];
      const allowed = new Set(["op", "timeoutMs", ...valueFields]);
      if (FIND_OPS.has(s.op))
        for (const name of ["query", "role", "container", "maxScrolls", "deltaY", "optional"])
          allowed.add(name);
      if (s.op === "click_point") for (const name of ["x", "y"]) allowed.add(name);
      if (!allowedFields(s, allowed)) throw new ValueError("Unsupported navigation step field");
      if (!timeoutOk(s)) throw new ValueError("Step timeout must be 100–20000ms");
      validateValues(s, index, baseOp(s.op));
      if (s.op === "screenshot" && index !== steps.length - 1)
        throw new ValueError("screenshot must be the final batch step");
      return;
    }
    if (!validSelector(s.selector))
      throw new ValueError("Each step needs an observed CSS selector of 1–16384 characters");
    if (
      !allowedFields(
        s,
        new Set([
          "op",
          "selector",
          "text",
          "value",
          "key",
          "checked",
          "files",
          "timeoutMs",
          "deltaX",
          "deltaY",
          "state",
        ]),
      )
    )
      throw new ValueError("Unsupported step field");
    if (!timeoutOk(s)) throw new ValueError("Step timeout must be 100–20000ms");
    if (
      "state" in s &&
      (s.op !== "wait" || !["visible", "hidden", "attached", "detached"].includes(s.state))
    )
      throw new ValueError("wait state must be visible, hidden, attached or detached");
    if (s.op === "scroll") validateScroll(s);
    else if ("deltaX" in s || "deltaY" in s)
      throw new ValueError("deltaX/deltaY are only valid for scroll");
    if (cloud && ["upload", "choose_files"].includes(s.op))
      throw new ValueError("Mac files cannot be implicitly uploaded from Oracle");
    validateValues(s, index, s.op);
    if (
      s.op === "press" &&
      !["Enter", "Tab", "Shift+Tab", "Escape", "ArrowDown", "ArrowUp", "Space"].includes(s.key)
    )
      throw new ValueError("Unsupported page key");
  });
  return steps;
}

export async function executeSteps(
  page,
  steps,
  uploadFiles = null,
  cloud = false,
  guard = null,
  learningHints = null,
  trace = null,
) {
  validateSteps(steps, cloud);
  const results = [];
  for (const [index, step] of steps.entries()) {
    checkpoint();
    await checkChallenge(page);
    if (step.op === "screenshot") {
      results.push({ step: index, status: "screenshot_requested" });
      continue;
    }
    let element = null;
    let navigation = null;
    let selector = step.selector ?? null;
    if (FIND_OPS.has(step.op)) {
      try {
        [element, navigation] = await seekTarget(
          page,
          guard,
          step,
          learningHints?.[String(index)] ?? null,
        );
        selector = navigation?.selector ?? selector;
      } catch (error) {
        if (!(error instanceof DiscoveryNeedsObservation)) throw error;
        if (step.optional && error.reason === "not_found") {
          results.push({ step: index, status: "skipped_not_found" });
          continue;
        }
        error.completed = [...results];
        error.step = index;
        throw error;
      }
    } else if (step.op === "click_point") {
      [element, , selector] = await pointTarget(page, guard, step);
    } else if (guard !== null) {
      try {
        await validateDocument(guard);
        if (!READ_OPS.has(step.op))
          element = await observedTarget(page, guard, step.selector, {
            scroll: step.op === "scroll",
          });
      } catch (error) {
        if (error instanceof TargetMismatch) {
          error.completed = [...results];
          error.step = index;
        }
        throw error;
      }
    }
    const identity =
      trace && !FIND_OPS.has(step.op) && !READ_OPS.has(baseOp(step.op))
        ? await describeTarget(page, selector)
        : null;
    const loc = element !== null ? element : page.locator(step.selector);
    const timeout = step.timeoutMs ?? 10000;
    const op = baseOp(step.op);
    try {
      if (!READ_OPS.has(op) && (op !== "press" || ["Enter", "Space"].includes(step.key))) {
        await guardRegularAction(
          page,
          selector,
          ["click_point", "choose_files"].includes(op) ? "click" : op,
        );
      }
      if (op === "click_point") {
        const box = await element.boundingBox();
        if (!box) throw new ValueError("Screenshot target disappeared");
        const [confirmed, point] = await pointTarget(page, guard, step);
        await releaseRemote(confirmed.dispose());
        await element.click({ position: { x: point.x - box.x, y: point.y - box.y }, timeout });
      } else if (op === "click") {
        await loc.click({ timeout });
      } else if (op === "fill") {
        const [type, hint] = await Promise.all([
          loc.getAttribute("type", { timeout }),
          loc.getAttribute("autocomplete", { timeout }),
        ]);
        if (type === "password" || /one-time-code|\bcc-(number|csc)/.test(hint ?? "")) {
          const refused = new PrivateField("This field takes a private value from the user");
          refused.completed = [...results];
          refused.step = index;
          throw refused;
        }
        await loc.fill(step.text, { timeout });
      } else if (op === "select") {
        await loc.selectOption(step.value, { timeout });
      } else if (op === "check") {
        await loc.setChecked(step.checked, { timeout });
      } else if (op === "press") {
        await loc.press(step.key, { timeout });
      } else if (op === "scroll") {
        const result = await scrollContainer(page, selector, step);
        results.push({ step: index, status: result.moved ? "scrolled" : "unchanged", ...result });
      } else if (op === "choose_files") {
        if (!uploadFiles?.length)
          throw new ValueError("Native validated project files are required");
        const [chooser] = await Promise.all([
          page.waitForEvent("filechooser", { timeout }),
          loc.click({ timeout }),
        ]);
        if (uploadFiles.length > 1 && !chooser.isMultiple())
          throw new ValueError("This file chooser accepts only one file; no files were sent");
        await chooser.setFiles(uploadFiles, { timeout });
        results.push({
          step: index,
          status: "files_selected",
          fileCount: uploadFiles.length,
          published: false,
        });
        trace?.push({ step, identity: null });
      } else if (op === "upload") {
        if (!uploadFiles?.length)
          throw new ValueError("Native validated project files are required");
        await loc.setInputFiles(uploadFiles, { timeout });
      } else if (op === "wait") {
        await loc.waitFor({ state: step.state ?? "visible", timeout });
      } else if (op === "text") {
        results.push({
          step: index,
          text: (await loc.innerText({ timeout })).slice(0, 16000),
          ...(navigation || {}),
        });
      } else if (op === "assert") {
        await expectContainText(loc, step.text, timeout);
      }
      if (!["text", "choose_files", "scroll"].includes(op))
        results.push({
          step: index,
          status: op === "assert" ? "verified" : "executed",
          ...(navigation || {}),
        });
      trace?.push({ step, identity });
    } finally {
      if (element !== null) await releaseRemote(element.dispose());
    }
  }
  return results;
}
