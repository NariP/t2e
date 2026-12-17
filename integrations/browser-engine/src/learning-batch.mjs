import { SkillStore, digest, pyRound2, pyTruthy, recipe } from "./learned-skills.mjs";
import { ValueError, now, pyDumps } from "./runtime.mjs";

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const argsOf = (req) => (has(req, "args") ? req.args : {});

export class BatchStore {
  constructor(store) {
    this.store = store;
    store.connect((db) => {
      db.execute(`CREATE TABLE IF NOT EXISTS learning_pending(
                id INTEGER PRIMARY KEY, batch TEXT, scope TEXT, steps TEXT, results TEXT,
                elapsed REAL, generation INTEGER, reused INTEGER, created REAL)`);
      db.execute(`CREATE TABLE IF NOT EXISTS learning_reports(
                batch TEXT PRIMARY KEY, report TEXT, created REAL)`);
    });
  }

  static key(req) {
    const run = argsOf(req).learningBatchId;
    if (
      typeof run !== "string" ||
      !([...run].length >= 1 && [...run].length <= 100) ||
      !pyTruthy(req.sid) ||
      !pyTruthy(req.org)
    ) {
      return null;
    }
    return digest([req.org, req.sid, run]);
  }
  key(req) {
    return BatchStore.key(req);
  }

  record(req, scope, steps, results, elapsed, generation, reused) {
    const plan = recipe(steps);
    const batch = this.key(req);
    if (!plan || !batch) return null;
    if (
      results !== null &&
      results !== undefined &&
      (results.length !== plan.length || results[results.length - 1].status !== "verified")
    ) {
      return null;
    }
    const evidence =
      results === null || results === undefined
        ? null
        : results.map((r) => {
            const kept = {};
            for (const k of ["status", "scrolls", "observations"]) if (k in r) kept[k] = r[k];
            return kept;
          });
    const stored = this.store.connect((db) => {
      if (db.execute("SELECT 1 FROM learning_reports WHERE batch=?", [batch]).fetchone())
        return false;
      db.execute("INSERT INTO learning_pending VALUES(NULL,?,?,?,?,?,?,?,?)", [
        batch,
        scope,
        pyDumps(plan),
        pyDumps(evidence),
        elapsed,
        generation,
        reused ? 1 : 0,
        now(),
      ]);
      db.execute("DELETE FROM learning_pending WHERE created<?", [now() - 7 * 86400]);
      db.execute(
        "DELETE FROM learning_pending WHERE id NOT IN (SELECT id FROM learning_pending ORDER BY id DESC LIMIT 512)",
      );
      return true;
    });
    return stored ? digest(plan) : null;
  }

  finish(req) {
    const batch = this.key(req);
    if (batch === null) throw new ValueError("A session-bound learning batch ID is required");
    const completed = argsOf(req).runStatus === "completed";
    return this.store.connect((db) => {
      db.execute("BEGIN IMMEDIATE");
      const prior = db
        .execute("SELECT report FROM learning_reports WHERE batch=?", [batch])
        .fetchone();
      if (prior) return JSON.parse(prior.report);
      const rows = db
        .execute("SELECT * FROM learning_pending WHERE batch=? ORDER BY id", [batch])
        .fetchall();
      const pair = (scope, ident) => JSON.stringify([scope, ident]);
      const failed = new Set(
        rows
          .filter((r) => JSON.parse(r.results) === null)
          .map((r) => pair(r.scope, digest(JSON.parse(r.steps)))),
      );
      const report = {
        status: completed ? "processed" : "discarded",
        observations: rows.length,
        adopted: 0,
        failures: failed.size,
        rolledBack: 0,
        comparisons: [],
      };
      for (const r of completed ? rows : []) {
        const steps = JSON.parse(r.steps);
        const results = JSON.parse(r.results);
        const ident = digest(steps);
        if (results === null || failed.has(pair(r.scope, ident))) continue;
        const old = db
          .execute("SELECT * FROM skills WHERE scope=? AND id=?", [r.scope, ident])
          .fetchone();
        if (old && old.failures !== r.generation) continue;
        if (old && r.reused) {
          const regression = r.elapsed > old.first_ms * 2 + 250;
          report.comparisons.push({
            skillId: ident,
            baselineMs: pyRound2(old.first_ms),
            currentMs: pyRound2(r.elapsed),
            regression,
          });
          if (regression) {
            db.execute(
              "UPDATE skills SET enabled=0, failures=failures+1, updated=? WHERE scope=? AND id=?",
              [now(), r.scope, ident],
            );
            report.rolledBack += 1;
            continue;
          }
        }
        this.store.applySuccess(db, r.scope, steps, results, r.elapsed, r.generation);
        report.adopted += 1;
      }
      report.comparisons = report.comparisons.slice(-8);
      db.execute("DELETE FROM learning_pending WHERE batch=?", [batch]);
      db.execute("INSERT INTO learning_reports VALUES(?,?,?)", [batch, pyDumps(report), now()]);
      db.execute(
        "DELETE FROM learning_reports WHERE batch NOT IN (SELECT batch FROM learning_reports ORDER BY created DESC LIMIT 128)",
      );
      return report;
    });
  }
}

export function finishBatch(req) {
  if (!pyTruthy(req.browserSkillsRoot)) return { status: "unavailable" };
  return new BatchStore(new SkillStore(req.browserSkillsRoot)).finish(req);
}
