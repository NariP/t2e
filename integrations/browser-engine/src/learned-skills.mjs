import { chmodSync, mkdirSync } from "node:fs";
import { isIPv4, isIPv6 } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BROWSER_RECIPE } from "../../../vendor/agent-kit/packages/contracts/src/recipe.mjs";
import { BatchStore } from "./learning-batch.mjs";
import { ValueError, now, pyDumps, sha256 } from "./runtime.mjs";

export const ALLOWED = new Set([
  "find_click",
  "find_fill",
  "find_select",
  "find_check",
  "wait",
  "assert",
]);
export const VALUE_FIELD = { find_fill: "text", find_select: "value" };

const isDict = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
function get(obj, key, fallback = null) {
  if (!isDict(obj))
    throw new TypeError(
      `'${obj === null ? "NoneType" : typeof obj}' object has no attribute 'get'`,
    );
  return has(obj, key) ? obj[key] : fallback;
}
const pyLen = (value) => [...value].length;
export function pyTruthy(value) {
  if (value === null || value === undefined || value === false || value === 0 || value === "")
    return false;
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Set || value instanceof Map) return value.size > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}
export function pyRound2(value) {
  if (!Number.isFinite(value)) return value;
  const eighths = value * 8;
  if (Number.isInteger(eighths) && eighths % 2 !== 0) {
    const hundredths = value * 100;
    const low = Math.floor(hundredths);
    return (low % 2 === 0 ? low : low + 1) / 100;
  }
  return Number(value.toFixed(2));
}

const C0_OR_SPACE = /^[\p{Cc} ]+/u;
const SCHEME_CHARS = /^[a-zA-Z0-9+\-.]+$/;
function checkBracketedNetloc(netloc) {
  const at = netloc.lastIndexOf("@");
  const hostPort = at >= 0 ? netloc.slice(at + 1) : netloc;
  const open = hostPort.indexOf("[");
  let hostname;
  if (open >= 0) {
    if (open > 0) throw new ValueError("Invalid IPv6 URL");
    const bracketed = hostPort.slice(open + 1);
    const close = bracketed.indexOf("]");
    hostname = close >= 0 ? bracketed.slice(0, close) : bracketed;
    const port = close >= 0 ? bracketed.slice(close + 1) : "";
    if (port && !port.startsWith(":")) throw new ValueError("Invalid IPv6 URL");
  } else {
    const colon = hostPort.indexOf(":");
    hostname = colon >= 0 ? hostPort.slice(0, colon) : hostPort;
  }
  if (hostname.startsWith("v")) {
    if (!/^v[a-fA-F0-9]+\..+$/s.test(hostname))
      throw new ValueError("IPvFuture address is invalid");
  } else if (isIPv4(hostname)) {
    throw new ValueError("An IPv4 address cannot be in brackets");
  } else if (!isIPv6(hostname)) {
    throw new ValueError(`'${hostname}' does not appear to be an IPv4 or IPv6 address`);
  }
}
export function urlsplit(input) {
  let url = String(input)
    .replace(C0_OR_SPACE, "")
    .replace(/[\t\r\n]/g, "");
  let scheme = "";
  let netloc = null;
  let query = "";
  let fragment = "";
  const i = url.indexOf(":");
  if (i > 0 && /^[a-zA-Z]/.test(url[0]) && SCHEME_CHARS.test(url.slice(0, i))) {
    scheme = url.slice(0, i).toLowerCase();
    url = url.slice(i + 1);
  }
  if (url.slice(0, 2) === "//") {
    let delim = url.length;
    for (const c of "/?#") {
      const w = url.indexOf(c, 2);
      if (w >= 0) delim = Math.min(delim, w);
    }
    netloc = url.slice(2, delim);
    url = url.slice(delim);
    if (
      (netloc.includes("[") && !netloc.includes("]")) ||
      (netloc.includes("]") && !netloc.includes("["))
    ) {
      throw new ValueError("Invalid IPv6 URL");
    }
    if (netloc.includes("[") && netloc.includes("]")) checkBracketedNetloc(netloc);
  }
  let cut = url.indexOf("#");
  if (cut >= 0) {
    fragment = url.slice(cut + 1);
    url = url.slice(0, cut);
  }
  cut = url.indexOf("?");
  if (cut >= 0) {
    query = url.slice(cut + 1);
    url = url.slice(0, cut);
  }
  if (netloc && /[^\p{ASCII}]/u.test(netloc)) {
    const n = netloc.replace(/[@:#?]/g, "");
    const normalized = n.normalize("NFKC");
    if (n !== normalized && /[/?#@:]/.test(normalized)) {
      throw new ValueError(
        `netloc '${netloc}' contains invalid characters under NFKC normalization`,
      );
    }
  }
  return [scheme, netloc ?? "", url, query, fragment];
}

export function recipe(steps) {
  return BROWSER_RECIPE.normalize(steps);
}

export function parameters(plan) {
  return BROWSER_RECIPE.parameters(plan);
}

export function digest(value) {
  return sha256(pyDumps(value, { sortKeys: true, ensureAscii: false }));
}

class Connection {
  constructor(db) {
    this.db = db;
  }
  get inTransaction() {
    return this.db.isTransaction;
  }
  execute(sql, params = []) {
    if (!this.db.isTransaction && /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql))
      this.db.exec("BEGIN");
    const stmt = this.db.prepare(sql);
    const bound = params.map((p) => (typeof p === "boolean" ? Number(p) : (p ?? null)));
    if (stmt.columns().length) {
      const rows = stmt.all(...bound);
      return { rowcount: -1, fetchone: () => rows[0] ?? null, fetchall: () => rows };
    }
    const info = stmt.run(...bound);
    return { rowcount: Number(info.changes), fetchone: () => null, fetchall: () => [] };
  }
}

export class SkillStore {
  constructor(root) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.path = join(String(root), "skills.sqlite");
    this.connect((db) => {
      db.execute(`CREATE TABLE IF NOT EXISTS skills(
              scope TEXT, id TEXT, steps TEXT, hints TEXT, successes INTEGER, failures INTEGER,
              enabled INTEGER, first_ms REAL, last_ms REAL, updated REAL,
              PRIMARY KEY(scope,id))`);
    });
    chmodSync(this.path, 0o600);
  }

  connect(fn) {
    const raw = new DatabaseSync(this.path);
    try {
      raw.exec("PRAGMA busy_timeout=200");
      raw.exec("PRAGMA secure_delete=ON");
      const db = new Connection(raw);
      let value;
      try {
        value = fn(db);
      } catch (error) {
        if (raw.isTransaction) raw.exec("ROLLBACK");
        throw error;
      }
      if (raw.isTransaction) raw.exec("COMMIT");
      return value;
    } finally {
      raw.close();
    }
  }

  static scope(req, url) {
    const [scheme, netloc, path, query] = urlsplit(url);
    const context = has(req, "skillContextId") ? req.skillContextId : req.browserContextId;
    return digest([req.org, context, scheme, netloc, path, query]);
  }
  scope(req, url) {
    return SkillStore.scope(req, url);
  }

  list(scope) {
    const rows = this.connect((db) =>
      db
        .execute("SELECT * FROM skills WHERE scope=? ORDER BY updated DESC LIMIT 8", [scope])
        .fetchall(),
    );
    return rows.map((r) => ({
      id: r.id,
      status: r.enabled ? "active" : "suspended",
      steps: JSON.parse(r.steps),
      params: parameters(JSON.parse(r.steps)),
      successes: r.successes,
      failures: r.failures,
      firstExecutionMs: pyRound2(r.first_ms),
      lastExecutionMs: pyRound2(r.last_ms),
    }));
  }

  lookup(scope, steps) {
    const plan = recipe(steps);
    if (!plan) return null;
    const row = this.connect((db) =>
      db
        .execute("SELECT * FROM skills WHERE scope=? AND id=? AND enabled=1", [scope, digest(plan)])
        .fetchone(),
    );
    return row ? { id: row.id, failures: row.failures, hints: JSON.parse(row.hints) } : null;
  }

  resolve(scope, ident, params = null) {
    if (typeof ident !== "string" || !/^[a-f0-9]{64}$/.test(ident)) {
      throw new ValueError("Use a skillId returned for this page and profile");
    }
    const row = this.connect((db) =>
      db
        .execute("SELECT steps FROM skills WHERE scope=? AND id=? AND enabled=1", [scope, ident])
        .fetchone(),
    );
    if (row === null)
      throw new ValueError(
        "Saved procedure is missing, suspended, or belongs to another page/profile",
      );
    const steps = recipe(JSON.parse(row.steps));
    if (steps === null || digest(steps) !== ident)
      throw new ValueError("Saved procedure is invalid; nothing executed");
    const filled = BROWSER_RECIPE.fill(steps, pyTruthy(params) ? params : {});
    if (filled === null) {
      throw new ValueError(
        `Saved procedure needs params exactly for: ${parameters(steps).join(", ") || "(none)"}. Provide each as a string; nothing executed`,
      );
    }
    return filled;
  }

  success(scope, steps, results, elapsed, expectedFailures = null) {
    return this.connect((db) =>
      this.applySuccess(db, scope, steps, results, elapsed, expectedFailures),
    );
  }

  applySuccess(db, scope, steps, results, elapsed, expectedFailures = null) {
    const plan = recipe(steps);
    if (
      !plan ||
      results.length !== steps.length ||
      get(results[results.length - 1], "status") !== "verified"
    )
      return null;
    const hints = {};
    const n = Math.min(steps.length, results.length);
    for (let i = 0; i < n; i++) {
      if (steps[i].op.startsWith("find_") && get(results[i], "scrolls", 0) > 0)
        hints[String(i)] = { earlyScroll: true };
    }
    const ident = digest(plan);
    const expected = expectedFailures ?? null;
    db.execute(
      `INSERT INTO skills VALUES(?,?,?,?,1,0,1,?,?,?)
              ON CONFLICT(scope,id) DO UPDATE SET hints=excluded.hints,successes=successes+1,
              enabled=CASE WHEN ? IS NULL OR failures=? THEN 1 ELSE enabled END,last_ms=excluded.last_ms,updated=excluded.updated`,
      [scope, ident, pyDumps(plan), pyDumps(hints), elapsed, elapsed, now(), expected, expected],
    );
    db.execute(
      "DELETE FROM skills WHERE rowid NOT IN (SELECT rowid FROM skills ORDER BY updated DESC LIMIT 128)",
    );
    return ident;
  }

  generation(scope, steps) {
    const row = this.connect((db) =>
      db
        .execute("SELECT failures FROM skills WHERE scope=? AND id=?", [
          scope,
          digest(recipe(steps) || steps),
        ])
        .fetchone(),
    );
    return row ? row.failures : 0;
  }

  failure(scope, ident) {
    this.connect((db) => {
      db.execute(
        "UPDATE skills SET enabled=0,failures=failures+1,updated=? WHERE scope=? AND id=?",
        [now(), scope, ident],
      );
    });
  }

  forget(scope, ident) {
    return this.connect((db) => {
      let removed = Boolean(
        db.execute("DELETE FROM skills WHERE scope=? AND id=?", [scope, ident]).rowcount,
      );
      if (db.execute("SELECT 1 FROM sqlite_master WHERE name='learning_pending'").fetchone()) {
        for (const row of db
          .execute("SELECT id,steps FROM learning_pending WHERE scope=?", [scope])
          .fetchall()) {
          if (digest(JSON.parse(row.steps)) === ident) {
            db.execute("DELETE FROM learning_pending WHERE id=?", [row.id]);
            removed = true;
          }
        }
      }
      return removed;
    });
  }
}

export class LearningRun {
  constructor(req, url, steps) {
    this.store = null;
    this.hit = null;
    this.scope = null;
    this.steps = steps;
    this.started = performance.now() / 1000;
    this.warning = null;
    this.req = req;
    this.generation = 0;
    try {
      if (pyTruthy(req.browserSkillsRoot) && pyTruthy(req.org)) {
        this.store = new SkillStore(req.browserSkillsRoot);
        this.scope = this.store.scope(req, url);
        this.hit = this.store.lookup(this.scope, steps);
        this.generation = this.store.generation(this.scope, steps);
      }
    } catch {
      this.store = null;
      this.warning = "Skill memory unavailable; normal guarded execution used";
    }
  }

  async before(page) {
    if (!this.store || !recipe(this.steps)) return;
    try {
      const condition = this.steps[this.steps.length - 1];
      if (!has(condition, "selector")) throw new Error("KeyError: selector");
      const loc = page.locator(condition.selector);
      if ((await loc.count()) === 1) {
        if (!has(condition, "text")) throw new Error("KeyError: text");
        const text = condition.text;
        if (typeof text !== "string")
          throw new TypeError("'in <string>' requires string as left operand");
        if ((await loc.innerText({ timeout: 500 })).includes(text)) {
          this.store = null;
          this.hit = null;
        }
      }
    } catch {
      this.store = null;
      this.hit = null;
    }
  }

  hints() {
    return this.hit ? this.hit.hints : {};
  }

  finish(results = null) {
    if (!this.store) return { status: this.warning ? "unavailable" : "disabled" };
    try {
      const elapsed = (performance.now() / 1000 - this.started) * 1000;
      if (results === null || results === undefined) {
        if (this.hit) this.store.failure(this.scope, this.hit.id);
        new BatchStore(this.store).record(
          this.req,
          this.scope,
          this.steps,
          null,
          elapsed,
          this.generation,
          Boolean(this.hit),
        );
        return { status: this.hit ? "suspended" : "not_learned" };
      }
      const ident = new BatchStore(this.store).record(
        this.req,
        this.scope,
        this.steps,
        results,
        elapsed,
        this.generation,
        Boolean(this.hit),
      );
      const adopted = this.hit ? "reused" : "queued";
      return {
        status: ident ? adopted : "ineligible",
        skillId: ident,
        adoption: "after_run",
      };
    } catch {
      return { status: "unavailable", guidance: "Execution result is unchanged; do not replay" };
    }
  }
}
