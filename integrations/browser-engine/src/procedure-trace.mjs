import { worldOf } from "./isolated-world.mjs";
import { SkillStore, digest } from "./learned-skills.mjs";
import { BatchStore } from "./learning-batch.mjs";
import { ValueError, now, pyDumps } from "./runtime.mjs";

export const FIND_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "combobox",
  "menuitem",
  "option",
  "tab",
  "checkbox",
  "radio",
]);
const ID = /^\d{6,}$|^[\d,]{6,}$|^[0-9a-f]{16,}$|^[0-9a-f-]{32,36}$/i;
const MIN_STEPS = 2;

export function routeTemplate(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(u.protocol)) return null;
  const path = u.pathname
    .split("/")
    .map((p) => (ID.test(p) ? ":id" : p))
    .join("/");
  const keys = [...new Set(u.searchParams.keys())].sort();
  return u.host + path + (keys.length ? `?${keys.join("&")}` : "");
}

const DESCRIBE = `(selector) => {
  let el; try { el = document.querySelector(selector); } catch { return null; }
  if (!el) return null;
  const roleOf = e => {
    const r = e.getAttribute('role'); if (r) return r;
    const t = e.tagName.toLowerCase(), type = (e.getAttribute('type') || '').toLowerCase();
    if (t === 'button' || (t === 'input' && ['button', 'submit', 'reset'].includes(type))) return 'button';
    if (t === 'a' && e.hasAttribute('href')) return 'link';
    if (t === 'select') return 'combobox';
    if (t === 'input' && type === 'checkbox') return 'checkbox';
    if (t === 'input' && type === 'radio') return 'radio';
    if (t === 'textarea' || (t === 'input' && !['hidden', 'file', 'image'].includes(type)) || e.isContentEditable) return 'textbox';
    return null;
  };
  const nameOf = e => (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || (e.isContentEditable ? e.getAttribute('placeholder') : e.innerText) || e.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 160);
  // A click often lands on an inner span: use the nearest control.
  const control = el.closest('button,a[href],input,textarea,select,[role]') || el;
  const role = roleOf(control), name = nameOf(control);
  if (!role || !name) return {role, name, unique: false};
  const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const same = [...document.querySelectorAll('button,a[href],input,textarea,select,[role],[contenteditable=true]')]
    .filter(e => visible(e) && roleOf(e) === role && nameOf(e) === name).length;
  return {role, name, unique: same === 1};
}`;

export async function describeTarget(page, selector) {
  if (!selector) return null;
  try {
    return await worldOf(page).evaluate(DESCRIBE, selector);
  } catch {
    return null;
  }
}

function slotOf(op, step) {
  if (op === "find_check") return { checked: step.checked };
  return { find_fill: { input: "text" }, find_select: { input: "value" } }[op] ?? {};
}
export function semanticStep(step, identity) {
  const op = step.op;
  if (["wait", "text", "assert", "screenshot", "scroll", "find_text"].includes(op))
    return undefined;
  if (op === "select_rows") return { op: "select_rows", input: "rows" };
  if (op.startsWith("find_")) {
    const role =
      step.role ??
      {
        find_click: "button",
        find_fill: "textbox",
        find_select: "combobox",
        find_check: "checkbox",
      }[op];
    if (!step.query || !FIND_ROLES.has(role)) return null;
    return {
      op,
      query: step.query,
      role,
      ...slotOf(op, step),
    };
  }
  if (!identity?.unique || !FIND_ROLES.has(identity.role)) return null;
  const target = { query: identity.name, role: identity.role };
  if (op === "click" || op === "click_point")
    return identity.role === "checkbox" ? null : { op: "find_click", ...target };
  if (op === "fill") return { op: "find_fill", ...target, input: "text" };
  if (op === "select") return { op: "find_select", ...target, input: "value" };
  if (op === "check") return { op: "find_check", ...target, checked: step.checked };
  return null;
}

export class ProcedureStore {
  constructor(store) {
    this.store = store;
    store.connect((db) => {
      db.execute(`CREATE TABLE IF NOT EXISTS procedure_trace(
                id INTEGER PRIMARY KEY, batch TEXT, org TEXT, route TEXT, steps TEXT, created REAL)`);
      db.execute(`CREATE TABLE IF NOT EXISTS procedures(
                signature TEXT PRIMARY KEY, org TEXT, phases TEXT, batches TEXT, count INTEGER,
                proposed INTEGER, updated REAL)`);
    });
  }

  record(req, url, steps) {
    const batch = BatchStore.key(req);
    if (!batch || !steps.length) return;
    const route = routeTemplate(url);
    this.store.connect((db) => {
      db.execute("INSERT INTO procedure_trace VALUES(NULL,?,?,?,?,?)", [
        batch,
        req.org,
        route,
        pyDumps(steps),
        now(),
      ]);
      db.execute("DELETE FROM procedure_trace WHERE created<?", [now() - 2 * 86400]);
      db.execute(
        "DELETE FROM procedure_trace WHERE id NOT IN (SELECT id FROM procedure_trace ORDER BY id DESC LIMIT 4000)",
      );
    });
  }

  breakAt(req) {
    this.record(req, "", [null]);
  }

  finish(req, completed) {
    const batch = BatchStore.key(req);
    if (!batch) return [];
    return this.store.connect((db) => {
      db.execute("BEGIN IMMEDIATE");
      const rows = db
        .execute("SELECT * FROM procedure_trace WHERE batch=? ORDER BY id", [batch])
        .fetchall();
      db.execute("DELETE FROM procedure_trace WHERE batch=?", [batch]);
      if (!completed) return [];
      const segments = [];
      let phases = [];
      const close = () => {
        const size = phases.reduce((n, p) => n + p.steps.length, 0);
        if (size >= MIN_STEPS) segments.push(phases);
        phases = [];
      };
      for (const row of rows) {
        for (const step of JSON.parse(row.steps)) {
          if (step === null) {
            close();
            continue;
          }
          const last = phases.at(-1);
          if (!last || last.route !== row.route) phases.push({ route: row.route, steps: [step] });
          else last.steps.push(step);
        }
      }
      close();
      const proposals = [];
      for (const segment of segments) {
        const signature = digest([req.org, segment]);
        const old = db
          .execute("SELECT * FROM procedures WHERE signature=?", [signature])
          .fetchone();
        const batches = old ? JSON.parse(old.batches) : [];
        if (batches.includes(batch)) continue;
        batches.push(batch);
        const count = (old?.count ?? 0) + 1;
        const propose = count >= 2 && !old?.proposed;
        db.execute("INSERT OR REPLACE INTO procedures VALUES(?,?,?,?,?,?,?)", [
          signature,
          req.org,
          pyDumps(segment),
          pyDumps(batches.slice(-20)),
          count,
          propose || old?.proposed ? 1 : 0,
          now(),
        ]);
        if (propose) proposals.push({ signature, org: req.org, runs: count, phases: segment });
      }
      return proposals;
    });
  }
}

export function procedureStore(req) {
  if (!req.browserSkillsRoot) return null;
  try {
    return new ProcedureStore(new SkillStore(req.browserSkillsRoot));
  } catch {
    return null;
  }
}

export const rowNames = (step) =>
  typeof step.names === "string"
    ? step.names
        .split("\n")
        .map((n) => n.trim())
        .filter(Boolean)
    : step.names;
export function validateRowNames(step) {
  const names = rowNames(step);
  if (
    !Array.isArray(names) ||
    names.length < 1 ||
    names.length > 60 ||
    !names.every((n) => typeof n === "string" && n.trim() && n.length <= 300)
  ) {
    throw new ValueError("select_rows needs names: 1–60 row names");
  }
}
