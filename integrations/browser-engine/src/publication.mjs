import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmdirSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { ENTITY_TABLE } from "./entity-table.mjs";
import { worldOf } from "./isolated-world.mjs";
import { ROWS, bindProof, collectReview } from "./publication-review.mjs";
import { ValueError, pageFn, pyDumps, releaseRemote, sha256 } from "./runtime.mjs";
import { accountId, entityType, ledgerScope, pyRegex, workflow } from "./workflow-knowledge.mjs";

export class PublicationBlocked extends ValueError {
  constructor(message) {
    super(message);
    this.name = "PublicationBlocked";
  }
}

const search = (pattern, text, flags = "") => new RegExp(pyRegex(pattern), flags).test(text);
const fullmatch = (pattern, text, flags = "") =>
  new RegExp(`^(?:${pyRegex(pattern)})$`, flags).test(text);
const lines = (text) => String(text).split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/);
const LABELS =
  "e=>{const target=e.closest('button,[role=button],a,[role=menuitem],input[type=submit],input[type=button]')||e;return [(target.getAttribute('aria-label')||target.innerText||(target.matches('input[type=submit],input[type=button]')?target.value:'')||'').trim()]}";
const FORM_LABELS =
  "e=>e.form?[...e.form.querySelectorAll('button,input[type=submit]')].map(b=>b.innerText||b.value||b.getAttribute('aria-label')||''):[]";
const FENCE =
  "(button,{proof,account,label,scopeQuery,dialogSelector})=>{\n      let blocked=false,clicked=false;\n      const listener=event=>{\n        const dialogs=[...document.querySelectorAll(dialogSelector)].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden');\n        const exact=(button.innerText||'').trim()===label.trim()&&proof.valid()&&dialogs.length===1&&dialogs[0]===proof.dialog&&proof.dialog.contains(button)&&new URL(location.href).searchParams.getAll(scopeQuery).length===1&&new URL(location.href).searchParams.get(scopeQuery)===account;\n        if(!exact){blocked=true;event.preventDefault();event.stopImmediatePropagation();}else clicked=true;\n      };\n      button.addEventListener('click',listener,true);\n      return {result:()=>({blocked,clicked}),remove:()=>button.removeEventListener('click',listener,true)};\n    }";

const BY_SELECTOR = (fn) =>
  `(a)=>{let found;try{found=document.querySelectorAll(a.selector)}catch{found=[]}if(found.length!==1)throw new Error("Target missing or ambiguous; read a fresh snapshot before executing");return (${fn})(found[0])}`;
export async function guardRegularAction(page, selector, op) {
  const rule = workflow(page.url());
  if (!rule || !["click", "press"].includes(op)) return;
  const policy = rule.commit;
  const protectedLabel = (label) =>
    search(policy.protectedLabelPattern, label, "i") &&
    !search(policy.openingLabelPattern, label, "i");
  if (typeof selector !== "string" || !selector)
    throw new ValueError("Read a fresh snapshot and act on an observed selector in this workflow");
  const labels = await worldOf(page)
    .evaluate(BY_SELECTOR(LABELS), { selector })
    .catch((error) => {
      throw new ValueError(String(error?.message ?? error));
    });
  if (labels.some(protectedLabel))
    throw new ValueError(
      "Use publish with typed expectedItems and a visible review dialog. Ordinary actions cannot commit this workflow.",
    );
  if (op === "press") {
    const formLabels = await worldOf(page)
      .evaluate(BY_SELECTOR(FORM_LABELS), { selector })
      .catch((error) => {
        throw new ValueError(String(error?.message ?? error));
      });
    if (formLabels.some(protectedLabel))
      throw new ValueError("Use publish for a form containing the protected commit control");
  }
}

export function expectedItems(args, rule, defaultType) {
  const intended = args.expectedItems;
  if (!Array.isArray(intended) || intended.length < 1 || intended.length > 30)
    throw new ValueError("expectedItems requires 1–30 intended items with type, id and name");
  const kinds = new Set(rule.entities.types.map((item) => item.type));
  const result = intended.map((a) => {
    if (
      !a ||
      typeof a !== "object" ||
      Array.isArray(a) ||
      !fullmatch(rule.entities.idPattern, String(a.id ?? "")) ||
      typeof a.name !== "string" ||
      !a.name.trim()
    ) {
      throw new ValueError("Each intended item needs its observed id and exact name");
    }
    const kind = "type" in a ? a.type : defaultType;
    if (!kinds.has(kind)) throw new ValueError("Item type is not declared in this workflow");
    const expected = "expectedText" in a ? a.expectedText : [];
    if (
      !Array.isArray(expected) ||
      expected.length > 10 ||
      expected.some((t) => typeof t !== "string" || !t.trim() || t.length > 500)
    )
      throw new ValueError("expectedText must contain observed final field text");
    return { ...a, type: kind, expectedText: expected };
  });
  if (new Set(result.map((a) => JSON.stringify([a.type, a.id]))).size !== result.length)
    throw new ValueError("Duplicate intended item IDs");
  return result;
}

export function matchRow(row, entry) {
  const entities = row.entities ?? [];
  const typed = entities.some((e) => e.id === entry.id && e.type === entry.type);
  const identity = typed || (!entities.length && row.ids.includes(entry.id));
  const classified = row.review;
  if (!entities.length && !row.ids.length && classified)
    return classified.type === entry.type && classified.name === entry.name;
  return identity && lines(row.text).includes(entry.name);
}

export class ReviewProof {
  constructor(items, guard) {
    this.items = items;
    this.guard = guard;
  }
  async dispose() {
    try {
      await releaseRemote(this.guard.evaluate((p) => p.dispose()));
    } finally {
      await releaseRemote(this.guard.dispose());
    }
  }
}

export async function review(page, args, button) {
  const rule = workflow(page.url(), true);
  const intended = expectedItems(args, rule, entityType(page.url(), rule));
  const dialogs = page.locator(`${rule.review.dialogSelector}:visible`);
  if ((await dialogs.count()) !== 1)
    throw new ValueError(
      "Open one configured review dialog showing the intended items before publishing",
    );
  const dialog = await dialogs.elementHandle();
  try {
    if (!(await button.evaluate((b, d) => d.contains(b), dialog)))
      throw new ValueError("Publish control must be inside the inspected review dialog");
    await button.scrollIntoViewIfNeeded({ timeout: 3000 });
    const [rows, recycled] = await collectReview(dialog);
    const selected = rows.filter((r) => r.selected && !r.header);
    if (rows.some((r) => r.mixed && !r.header))
      throw new ValueError("Review contains mixed selection; nothing published");
    const count = (list, fn) => list.filter(fn).length;
    if (
      selected.length !== intended.length ||
      intended.some((a) => count(selected, (r) => matchRow(r, a)) !== 1) ||
      selected.some((r) => count(intended, (a) => matchRow(r, a)) !== 1)
    ) {
      const show = (r) =>
        `${r.review ? `${r.review.type} ${r.review.name}` : (lines(r.text).filter(Boolean)[0] ?? "?")}`;
      const extra = selected.filter((r) => count(intended, (a) => matchRow(r, a)) !== 1).map(show);
      const missing = intended
        .filter((a) => count(selected, (r) => matchRow(r, a)) !== 1)
        .map((a) => `${a.type} ${a.name}`);
      throw new ValueError(
        `Selected review items do not exactly match expectedItems (including IDs and types). Checked but not expected: ${extra.join(", ") || "none"}. Expected but not checked (or not unique): ${missing.join(", ") || "none"}. Nothing was clicked or reserved: fix the selection yourself (execute select_rows with the intended names, or correct expectedItems if they were wrong), then call publish once more. Stop only if it is still the same after that.`,
      );
    }
    for (const entry of intended) {
      const row = selected.find((r) => matchRow(r, entry));
      const classified = row.review;
      const nameOnly = !row.ids.length && !row.entities.length;
      if (
        nameOnly &&
        count(
          rows,
          (r) => Boolean(r.review) && r.review.type === entry.type && r.review.name === entry.name,
        ) !== 1
      ) {
        throw new ValueError(
          "Duplicate review names without IDs: narrow to an unambiguous review before publishing. Nothing published.",
        );
      }
      if (classified && !rule.review.emptyErrors.includes(classified.error)) {
        throw new ValueError(
          `Selected item ${entry.name} has a review error (${classified.error}). Open that row's error details and fix it within the authorized scope, or exclude it and continue the other authorized items. Do not repeat Publish or stop at an explanation. If fixing it changes budget/test strategy beyond authorization, ask that specific decision. Nothing published.`,
        );
      }
      const missing = entry.expectedText.filter((t) => !lines(row.text).includes(t));
      const summaryOnly =
        classified &&
        rule.review.deferredChanges.includes(classified.change) &&
        !/[₩$€£¥]|\d[,.]\d/.test(classified.change);
      if (
        missing.length &&
        !(summaryOnly && missing.every((t) => fullmatch(rule.review.deferredValuePattern, t)))
      ) {
        throw new ValueError(
          "Review changed field values do not match expectedText; inspect the changed fields before retrying. Nothing published.",
        );
      }
      entry.identityVerifiedBy = nameOnly ? "unique_review_name_and_type" : "id_and_name";
      entry.pendingFieldVerification = missing;
    }
    if (rows.some((r) => !r.hasCheckbox && !r.header && r.ids.length))
      throw new ValueError("Review has unclassified items; cannot prove publication scope");
    const guard = await bindProof(dialog, rows, recycled);
    return new ReviewProof(intended, guard);
  } finally {
    await releaseRemote(dialog.dispose());
  }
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
        throw new ValueError("Durable publication ledger is busy; nothing published");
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

export function withLedger(root, account, scope, fn) {
  if (!root) throw new ValueError("Durable publication ledger unavailable; nothing published");
  mkdirSync(root, { recursive: true });
  const legacy = join(root, `${sha256(account)}.json`);
  const path = scope ? join(root, `${sha256(pyDumps([scope, account]))}.json`) : legacy;
  return locked(path, () => {
    const fd = openSync(path, "a+");
    try {
      chmodSync(path, 0o600);
      const size = fstatSync(fd).size;
      const buffer = Buffer.alloc(size);
      if (size) readSync(fd, buffer, 0, size, 0);
      const text = buffer.toString("utf8");
      let data = text ? JSON.parse(text) : {};
      if (!text && scope && existsSync(legacy)) {
        data = Object.fromEntries(
          Object.entries(JSON.parse(readFileSync(legacy, "utf8"))).filter(
            ([, v]) => v?.state === "attempted_unverified",
          ),
        );
      }
      const value = fn(data);
      ftruncateSync(fd, 0);
      writeSync(fd, pyDumps(data), 0);
      fsyncSync(fd);
      return value;
    } finally {
      closeSync(fd);
    }
  });
}

export const ledgerKeys = (entry) => [entry.id, `name:${entry.type ?? ""}:${entry.name}`];

export function reserve(root, sid, account, intended, scope = null) {
  withLedger(root, account, scope, (data) => {
    if (
      intended.some((a) => ledgerKeys(a).some((k) => data[k]?.state === "attempted_unverified"))
    ) {
      throw new ValueError(
        "This item already has a publication attempt. Use publication_status; do not replay after an uncertain outcome.",
      );
    }
    for (const entry of intended)
      for (const k of ledgerKeys(entry))
        data[k] = { session: sid, name: entry.name, state: "attempted_unverified" };
  });
}

export function releaseBlocked(root, sid, account, intended, scope = null) {
  withLedger(root, account, scope, (data) => {
    for (const entry of intended)
      for (const k of ledgerKeys(entry)) {
        const record = data[k];
        if (record?.session === sid && record?.state === "attempted_unverified")
          record.state = "blocked_before_delivery";
      }
  });
}

export async function publicationStatus(page, args, root = null) {
  const rule = workflow(page.url(), true);
  const intended = expectedItems(args, rule, entityType(page.url(), rule));
  const roots = page.locator("[role=grid]:visible,table:visible");
  let rows = [];
  for (let i = 0, n = await roots.count(); i < n; i++)
    rows.push(...(await roots.nth(i).evaluate(pageFn(ROWS))).rows);
  const entityRows = await page.evaluate(
    pageFn(
      `() => {const entities=${ENTITY_TABLE};return entities.rows(document.body).map(({selection,...r})=>r)}`,
    ),
  );
  const entityIds = new Set(entityRows.map((r) => r.id));
  rows = rows.filter((old) => !(old.ids ?? []).some((id) => entityIds.has(id)));
  for (const r of entityRows)
    rows.push({ ...r, entities: [{ id: r.id, type: r.type }], ids: [r.id] });
  const result = intended.map((entry) => {
    const matches = rows.filter((r) => matchRow(r, entry));
    let state = "unverified";
    if (matches.length === 1) {
      const row = matches[0];
      if (search(rule.commit.draftPattern, row.text, "i")) state = "draft";
      else if ((row.status ?? []).some((s) => fullmatch(rule.commit.publishedPattern, s, "i"))) {
        state =
          (rule.commit.statusOnlyTypes.includes(entry.type) || entry.expectedText.length) &&
          entry.expectedText.every((t) => lines(row.text).includes(t))
            ? "published"
            : "unverified";
      }
    }
    return { id: entry.id, name: entry.name, type: entry.type, state };
  });
  if (root) {
    const account = accountId(page.url(), rule);
    if (!account)
      throw new ValueError("Workflow account ID is not visible; cannot verify publication");
    withLedger(root, account, ledgerScope(page.url(), rule), (data) => {
      for (const entry of result)
        if (entry.state === "published" && entry.id in data)
          for (const k of ledgerKeys(entry)) if (k in data) data[k].state = "verified";
    });
  }
  return {
    items: result,
    published: result.every((r) => r.state === "published"),
    guidance:
      "Only published=true verifies these exact items in this observed table. Entity edits require expectedText containing the final changed field values unless the workflow explicitly defines a status-only completion. It does not prove delivery, spend, or creative contents. Draft/missing/ambiguous rows are not completion.",
  };
}

export async function publishChecked(page, button, proof, account, label) {
  const rule = workflow(page.url(), true);
  const fence = await button.evaluateHandle(pageFn(FENCE), {
    proof: proof.guard,
    account,
    label,
    scopeQuery: rule.commit.scopeQuery,
    dialogSelector: rule.review.dialogSelector,
  });
  try {
    await button.click({ timeout: 10000 });
    const outcome = await fence.evaluate((f) => f.result());
    if (outcome.blocked || !outcome.clicked)
      throw new PublicationBlocked(
        "Publication selection changed while waiting to click. Nothing published; inspect the review again.",
      );
  } finally {
    try {
      await releaseRemote(fence.evaluate((f) => f.remove()));
    } finally {
      await releaseRemote(fence.dispose());
    }
  }
}
