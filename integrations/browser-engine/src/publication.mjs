import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { worldOf } from "./isolated-world.mjs";
import lists from "./recognition.json" with { type: "json" };
import { terms } from "./recognition.mjs";
import { inspectReview } from "./review-list.mjs";
import {
  Lock,
  ValueError,
  limits,
  pageFn,
  pyDumps,
  releaseRemote,
  setDefault,
  sha256,
  timedLock,
} from "./runtime.mjs";

const WORDS = terms("publish_buttons");
const FINAL = new RegExp(
  `^(?:${WORDS})(?: (?:${terms("publish_modifiers")}))?(?:\\s*\\(?\\d+\\)?(?:${terms("count_units")})?)?$`,
  "i",
);
const REVIEW = `(g,a)=>(${inspectReview})(g,a,${shows},${JSON.stringify(terms("count_units"))})`;
const VIEW = `scope=>{
  const nodes=scope?document.querySelectorAll(scope):[document.body];
  if(nodes.length!==1||!nodes[0].getClientRects().length)throw new Error("Expected one visible result. Call snapshot and choose one result row.");
  const lines=nodes[0].innerText.split(/\\n/u).map(line=>line.replace(/\\s+/g," ").trim()).filter(Boolean);
  return {text:lines.join(" "),lines,fields:[]};
}`;
const LABELS =
  "e=>{const target=e.closest('button,[role=button],a,[role=menuitem],[role=tab],[role=link],input[type=submit],input[type=button],input[type=image]');if(!target||target.matches('[role=tab],[role=menuitem],[role=link],a:not([role=button])'))return [];return [target.getAttribute('aria-label'),target.innerText,target.value].filter(Boolean).map(s=>s.trim())}";
const FORM_LABELS = `e=>e.form&&!e.closest('[role=tab],[role=menuitem],[role=link]')?[...e.form.querySelectorAll('button:not([type=button]),input[type=submit]')].flatMap(b=>(${LABELS})(b)):[]`;
const BY_SELECTOR = (fn) =>
  `(a)=>{let found;try{found=document.querySelectorAll(a.selector)}catch{found=[]}if(found.length!==1)throw new Error("Target missing or ambiguous; read a fresh snapshot before executing");return (${fn})(found[0])}`;

const clean = (text) => text.replace(/\s+/g, " ").trim();

async function labelsOf(page, fn, selector) {
  if (typeof selector !== "string" || !selector) return [];
  try {
    return await worldOf(page).evaluate(BY_SELECTOR(fn), { selector });
  } catch (error) {
    throw new ValueError(String(error?.message ?? error));
  }
}

export async function guardRegularAction(page, selector, op) {
  if (!["click", "press"].includes(op)) return;
  const labels = await labelsOf(page, LABELS, selector);
  if (op === "press") labels.push(...(await labelsOf(page, FORM_LABELS, selector)));
  if (labels.some((label) => FINAL.test(label)))
    throw new ValueError(
      "Use publish with expectedText for a final button such as publish, send or pay. Ordinary steps cannot press it. Nothing was clicked.",
    );
}

function texts(value, name, required) {
  const list = value ?? [];
  if (
    !Array.isArray(list) ||
    (required && !list.length) ||
    list.length > 30 ||
    list.some((text) => typeof text !== "string" || !clean(text) || text.length > 500)
  )
    throw new ValueError(`${name} needs 1–30 visible texts. Call snapshot to check the review`);
  return [...new Set(list.map(clean))];
}

function region(args) {
  const { scope } = args;
  if (scope === undefined || scope === null) return null;
  if (typeof scope !== "string" || !scope || scope.length > 2000)
    throw new ValueError("scope must identify one region. Call snapshot to choose one");
  return scope;
}

function shows(state, text) {
  const whole = new RegExp(
    `(?<![\\p{L}\\p{N}]|\\p{N}[.,])${text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}(?![\\p{L}\\p{N}]|[.,]\\p{N})`,
    "u",
  );
  return [state.text, ...state.fields].some((value) => whole.test(value));
}

function locked(path, fn) {
  const lock = `${path}.lock`;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30000) {
          rmdirSync(lock);
          continue;
        }
      } catch {}
      throw new ValueError(
        "The publication record is busy. Call publication_status to check the last attempt.",
      );
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {}
  }
}

function withRecord(root, sid, url, fn, readOnly = false) {
  if (!root)
    throw new ValueError("Publication storage is unavailable. Call status before publishing.");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, `${sha256(pyDumps([sid, new URL(url).origin]))}.json`);
  return locked(path, () => {
    const data = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    const value = fn(data);
    if (readOnly || !Object.keys(data).length) return value;
    const next = `${path}.next`;
    const file = openSync(next, "w", 0o600);
    try {
      writeSync(file, JSON.stringify(data));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(next, path);
    return value;
  });
}
const keyOf = (expected) => sha256(pyDumps([...expected].sort()));

const clicks = new Map();
const failure = new RegExp(
  String.raw`\b(?:${terms("failure_messages")})\b|(?:${terms("failed_actions")})\s*(?:${terms("failure_suffixes")})`,
  "iu",
);
const uncertain = new RegExp(
  String.raw`\b(?:${lists.pending_messages.en.join("|")})\b|${lists.pending_messages.ko.join("|")}`,
  "iu",
);

export async function publishOnce(page, button, args, req, guard) {
  const { publicationRoot: root, sid } = req;
  const expected = texts(args.expectedText, "expectedText", true);
  const url = page.url();
  const key = keyOf(expected);
  const account = pyDumps([
    req.skillContextId ?? req.endpoint,
    req.browserContextId,
    new URL(url).origin,
  ]);
  const mark = (state, proof) =>
    withRecord(
      root,
      sid,
      url,
      (data) => {
        if (state !== "blocked" && data[key] === "attempted")
          throw new ValueError(
            "This already had a publication attempt without proof of the result. Call publication_status before retrying.",
          );
        if (state === "checking") return;
        if (proof) data[`${key}:review`] = proof;
        data[key] = state;
      },
      state === "checking",
    );
  mark("checking");
  const { selector, selectedCount, reviewedToEnd } = args;
  const fence = await guard.evaluateHandle(pageFn(REVIEW), {
    selector,
    scope: region(args),
    expected,
    selectedCount,
    reviewedToEnd,
  });
  try {
    const issue = await fence.evaluate((f) => f.error);
    if (issue) throw new ValueError(issue);
    const identities = await fence.evaluate((f) => f.identities);
    const relevant = identities.length ? identities : expected;
    await button.scrollIntoViewIfNeeded({ timeout: limits.PUBLISH_SCROLL_MS });
    const stale = await guard.evaluate(
      pageFn(`(_,items)=>{
       const shows=${shows};
       return document.body.innerText.split(/\\n/u).some(line=>${failure}.test(line)&&items.some(text=>shows({text:line,fields:[]},text)));
    }`),
      relevant,
    );
    const proof = { identities: relevant.map((text) => sha256(text)), stale };
    const lock = setDefault(clicks, account, () => new Lock());
    try {
      await timedLock(lock, "publicationQueueMs", async () => {
        const changed = await fence.evaluate((f) => f.arm());
        if (changed) throw new ValueError(`Review changed. ${changed}`);
        mark("attempted", proof);
        let outcome;
        try {
          await button.click({ timeout: limits.PUBLISH_CLICK_MS, noWaitAfter: true });
          outcome = await fence.evaluate((f) => f.result()).catch(() => ({ clicked: true }));
        } catch {
          const untouched = await fence
            .evaluate((f) => !f.result().clicked && !f.result().blocked)
            .catch(() => false);
          if (untouched) {
            mark("blocked");
            throw new ValueError(
              "The button could not be pressed, so nothing was clicked. Call snapshot, clear what covers it, then publish again.",
            );
          }
          throw new ValueError(
            "The click could not be confirmed. Call publication_status before retrying.",
          );
        }
        if (outcome.blocked) {
          mark("blocked");
          throw new ValueError(
            `Reviewed target or selection changed at click. ${outcome.reason || "Call snapshot to check the button."}`,
          );
        }
        if (!outcome.clicked)
          throw new ValueError("Click result unknown. Call publication_status before retrying.");
      });
    } finally {
      if (!lock.locked) clicks.delete(account);
    }
  } finally {
    await releaseRemote(fence.evaluate((f) => f.remove?.()));
    await releaseRemote(fence.dispose());
  }
  return {
    state: "attempted_unverified",
    published: false,
    expectedText: expected,
    next: "A click or toast is not proof. Call publication_status with the same expectedText and visible evidence of success or explicit failureEvidence.",
  };
}

export async function publicationStatus(page, args, root, sid) {
  const expected = texts(args.expectedText, "expectedText", true);
  const evidence = texts(args.evidence, "evidence", false);
  const failed = texts(args.failureEvidence, "failureEvidence", false);
  const scope = region(args);
  let state;
  try {
    state = await worldOf(page).evaluate(pageFn(VIEW), scope);
  } catch {
    throw new ValueError(
      "No unique visible result. Call snapshot and choose one result row for publication_status.",
    );
  }
  let requested = expected;
  if (evidence.length) requested = evidence;
  if (failed.length) requested = failed;
  const items = requested.map((text) => ({ text, visible: shows(state, text) }));
  const visible = state.lines.some((line) =>
    requested.every((text) => shows({ text: line, fields: [] }, text)),
  );
  const identified = expected.some(
    (text) =>
      shows(state, text) && requested.some((value) => shows({ text: value, fields: [] }, text)),
  );
  let confirmed =
    evidence.some((text) => !expected.includes(text)) &&
    visible &&
    identified &&
    evidence.length > 0 &&
    !failed.length &&
    !failure.test(state.text) &&
    !uncertain.test(state.text);
  const rejected =
    visible &&
    identified &&
    scope &&
    failed.length > 0 &&
    !evidence.length &&
    failure.test(failed.join(" ")) &&
    state.lines.length === 1 &&
    !uncertain.test(state.text);
  let retryAllowed = false;
  if (confirmed || rejected)
    withRecord(root, sid, page.url(), (data) => {
      const key = keyOf(expected);
      if (data[key] !== "attempted") return;
      const review = data[`${key}:review`];
      const identified = expected.filter((text) => review?.identities.includes(sha256(text)));
      if (identified.some((text) => !shows(state, text))) {
        confirmed = false;
        return;
      }
      if (confirmed) data[key] = "verified";
      else {
        if (!review || review.stale || !identified.length) return;
        const proof = `${key}:failure`;
        const stamp = keyOf(failed);
        if (data[proof] === stamp) return;
        data[proof] = stamp;
        data[key] = "failed";
        retryAllowed = true;
      }
    });
  return {
    confirmed,
    retryAllowed,
    items,
    guidance:
      "Call publication_status on one result row with the item and explicit success evidence or failureEvidence. Never retry an unknown outcome.",
  };
}
