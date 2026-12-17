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
import { ValueError, pageFn, pyDumps, releaseRemote, sha256 } from "./runtime.mjs";

const WORDS =
  "publish|post|send|submit order|place order|pay|purchase|buy|게시|게시하기|발행|발행하기|보내기|전송|전송하기|결제|결제하기|구매|구매하기|주문하기";
const FINAL = new RegExp(
  `^(?:${WORDS})(?: (?:now|all|changes|selected))?(?:\\s*\\(?\\d+\\)?(?:개|건)?)?$`,
  "i",
);
const REGION = `const region=(button,scope)=>{
  if(scope){const found=document.querySelectorAll(scope);if(found.length!==1)throw new Error('scope must match one region');return found[0];}
  return button?.closest('dialog,[role=dialog],[role=alertdialog],form')??document.body;
};
const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
const clean=t=>String(t??'').replace(/\\s+/g,' ').trim();
const read=(root)=>{
  const fields=[...root.querySelectorAll('input,textarea,select')].filter(visible)
    .filter(e=>!['password','checkbox','radio','file','hidden'].includes(e.type))
    .map(e=>clean(e.tagName==='SELECT'?e.selectedOptions[0]?.text:e.value)).filter(Boolean);
  const boxes=[...root.querySelectorAll('input[type=checkbox],[role=checkbox]')].filter(visible)
    .filter(e=>!e.closest('th,[role=columnheader],[role=switch]'));
  const on=e=>e.checked===true||e.getAttribute('aria-checked')==='true';
  const declared=[...root.querySelectorAll('[aria-rowcount]')].map(e=>({want:Number(e.getAttribute('aria-rowcount')),have:e.querySelectorAll('[role=row],tr').length}));
  return {text:clean(root.innerText),fields,boxes:boxes.length,selected:boxes.filter(on).length,
    mixed:boxes.some(e=>e.indeterminate||e.getAttribute('aria-checked')==='mixed'),
    hidden:declared.some(d=>d.want>d.have)};
};`;
const REVIEW = `(button,scope)=>{${REGION}return read(region(button,scope))}`;
const VIEW = `(scope)=>{${REGION}return read(region(null,scope))}`;
const FENCE = `(button,{scope,baseline})=>{${REGION}
  const root=region(button,scope);let blocked=false,clicked=false;
  const listener=event=>{
    if(root.isConnected&&root.contains(button)&&JSON.stringify(read(root))===baseline)clicked=true;
    else{blocked=true;event.preventDefault();event.stopImmediatePropagation();}
  };
  button.addEventListener('click',listener,true);
  return {result:()=>({blocked,clicked}),remove:()=>button.removeEventListener('click',listener,true)};
}`;
const LABELS =
  "e=>{const target=e.closest('button,[role=button],a,[role=menuitem],input[type=submit],input[type=button]')||e;return [(target.getAttribute('aria-label')||target.innerText||target.value||'').trim()]}";
const FORM_LABELS =
  "e=>e.form?[...e.form.querySelectorAll('button:not([type=button]),input[type=submit]')].map(b=>(b.getAttribute('aria-label')||b.innerText||b.value||'').trim()):[]";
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
    throw new ValueError(`${name} needs 1–30 short texts that are visible on the page`);
  return [...new Set(list.map(clean))];
}

function region(args) {
  const { scope } = args;
  if (scope === undefined || scope === null) return null;
  if (typeof scope !== "string" || !scope || scope.length > 2000)
    throw new ValueError("scope must be one observed region selector");
  return scope;
}

function shows(state, text) {
  const whole = new RegExp(
    `(?<![\\p{L}\\p{N}]|\\p{N}[.,])${text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}(?![\\p{L}\\p{N}]|[.,]\\p{N})`,
    "u",
  );
  return [state.text, ...state.fields].some((value) => whole.test(value));
}

export async function review(button, args) {
  const expected = texts(args.expectedText, "expectedText", true);
  const scope = region(args);
  const state = await button.evaluate(pageFn(REVIEW), scope);
  const missing = expected.filter((text) => !shows(state, text));
  if (missing.length)
    throw new ValueError(
      `Not shown next to this button: ${missing.join(" / ")}. Nothing was clicked. Check the review again, or correct expectedText if it was wrong.`,
    );
  if (state.mixed)
    throw new ValueError("The review has a partly selected item. Nothing was clicked.");
  if (state.boxes) {
    if (!Number.isInteger(args.selectedCount))
      throw new ValueError(
        `This review has ${state.boxes} checkboxes, ${state.selected} selected. Pass selectedCount with the number you intend. Nothing was clicked.`,
      );
    if (state.selected !== args.selectedCount)
      throw new ValueError(
        `The review has ${state.selected} selected, not ${args.selectedCount}. Select only the intended items first. Nothing was clicked.`,
      );
    if (state.hidden)
      throw new ValueError(
        "The list declares more rows than it shows. Filter it to the intended items so that every row can be checked. Nothing was clicked.",
      );
  }
  return { expected, scope, baseline: JSON.stringify(state) };
}

function locked(path, fn) {
  const lock = `${path}.lock`;
  const started = Date.now();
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
      if (Date.now() - started > 10000)
        throw new ValueError("The publication record is busy; nothing was clicked");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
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

function withRecord(root, sid, url, fn) {
  if (!root) throw new ValueError("The publication record is unavailable; nothing was clicked");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, `${sha256(pyDumps([sid, new URL(url).origin]))}.json`);
  return locked(path, () => {
    const data = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    const value = fn(data);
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

export async function publishOnce(page, button, args, root, sid) {
  const { expected, scope, baseline } = await review(button, args);
  const url = page.url();
  const key = keyOf(expected);
  const mark = (state) =>
    withRecord(root, sid, url, (data) => {
      if (state === "attempted" && data[key] === "attempted")
        throw new ValueError(
          "This already had a publication attempt without proof of the result. Check it with publication_status; never press it again while the outcome is unknown.",
        );
      data[key] = state;
    });
  mark("attempted");
  const fence = await button.evaluateHandle(pageFn(FENCE), { scope, baseline });
  let outcome;
  try {
    await button.click({ timeout: 10000 });
    outcome = await fence.evaluate((f) => f.result()).catch(() => ({ clicked: true }));
  } finally {
    await releaseRemote(fence.evaluate((f) => f.remove()));
    await releaseRemote(fence.dispose());
  }
  if (outcome.blocked || !outcome.clicked) {
    mark("blocked");
    throw new ValueError(
      "The reviewed content changed at the moment of the click, so it was not published. Read the review again.",
    );
  }
  return {
    state: "attempted_unverified",
    published: false,
    expectedText: expected,
    next: "A click or a success toast is not proof. Open the place where the result appears and call publication_status with the same expectedText and the evidence you see there.",
  };
}

export async function publicationStatus(page, args, root, sid) {
  const expected = texts(args.expectedText, "expectedText", true);
  const evidence = texts(args.evidence, "evidence", false);
  const state = await page.evaluate(pageFn(VIEW), region(args));
  const items = (evidence.length ? evidence : expected).map((text) => ({
    text,
    visible: shows(state, text),
  }));
  const confirmed = evidence.length > 0 && items.every((item) => item.visible);
  if (confirmed)
    withRecord(root, sid, page.url(), (data) => {
      const key = keyOf(expected);
      if (data[key] === "attempted") data[key] = "verified";
    });
  return {
    confirmed,
    items,
    guidance:
      "confirmed needs evidence: text that appears only after success, such as the item with its live status in the list. Draft, scheduled, in review or missing is not published.",
  };
}
