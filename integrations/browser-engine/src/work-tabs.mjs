import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ValueError, pyDumps, sha256 } from "./runtime.mjs";

export class WorkTabs {
  static LIMIT = 3;
  constructor() {
    this.owned = new Map();
  }

  state(req, tabs) {
    const key = JSON.stringify([req.endpoint, req.browserContextId, req.sid]);
    let path = null;
    if (req.workTabsRoot) {
      path = join(
        req.workTabsRoot,
        `${sha256(pyDumps([req.org ?? null, req.browserContextId, req.sid]))}.json`,
      );
    }
    if (!this.owned.has(key)) {
      this.owned.set(
        key,
        new Set(path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : []),
      );
    }
    const live = new Set(tabs.map((t) => t.targetId));
    const owned = this.owned.get(key);
    for (const id of [...owned]) if (!live.has(id)) owned.delete(id);
    return [owned, path];
  }

  usedElsewhere(req, target) {
    for (const [key, ids] of this.owned) {
      const [endpoint, context, sid] = JSON.parse(key);
      if (
        endpoint === req.endpoint &&
        context === req.browserContextId &&
        sid !== req.sid &&
        ids.has(target)
      )
        return true;
    }
    return false;
  }

  save(owned, path) {
    if (!path) return;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = path.replace(/\.json$/, ".tmp");
    writeFileSync(tmp, pyDumps([...owned].sort()));
    renameSync(tmp, path);
  }

  choose(req, tabs, url, selected, others) {
    const [owned, path] = this.state(req, tabs);
    this.save(owned, path);
    const args = req.args;
    const same = tabs.filter((t) => t.url === url && !others.has(t.targetId));
    const preferred =
      same.find((t) => t.targetId === selected) ?? same.find((t) => owned.has(t.targetId)) ?? null;
    if (preferred || same.length === 1) return (preferred ?? same[0]).targetId;
    if (same.length > 1)
      throw new ValueError(
        "Multiple existing tabs already show this URL. Select an observed tabId; no new tab opened.",
      );
    if (args.newTab) {
      if (typeof args.reason !== "string" || !args.reason.trim() || args.reason.length > 200)
        throw new ValueError(
          "An additional work tab requires a short reason for independent parallel work",
        );
    } else if (owned.size && args.action !== "reopen") {
      throw new ValueError(
        "This conversation already has work tabs. Reuse one with snapshot/navigate; finish_tab closes completed owned work. Only independent parallel work needs open newTab:true with reason. No new tab opened.",
      );
    }
    if (owned.size >= WorkTabs.LIMIT)
      throw new ValueError(
        "This conversation already has 3 work tabs. Reuse an existing tab or finish_tab on a completed owned work tab; do not close unfinished work. No new tab opened.",
      );
    return null;
  }

  created(req, tabs, target) {
    const [owned, path] = this.state(req, tabs);
    owned.add(target);
    this.save(owned, path);
  }
  forget(req, tabs, target) {
    const [owned, path] = this.state(req, tabs);
    owned.delete(target);
    this.save(owned, path);
  }
}
