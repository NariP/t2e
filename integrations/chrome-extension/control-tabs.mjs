import { Tabs } from "./kit.mjs";

const CLIENT = "t2e";
const titlesKey = "t2e-session-titles";
const owner = (sid) => ({ clientId: CLIENT, sessionId: sid });

export class ControlTabs {
  constructor(api) {
    this.api = api;
    this.titles = {};
    this.shared = new Tabs({
      api,
      storageKey: "t2e-control-tabs",
      siteAccess: "debugger",
      allowBlank: true,
      groupLabel: ({ sessionId }) => this.titles[sessionId] || "T2E",
    });
  }
  async restore() {
    await this.shared.restore();
    this.titles = (await this.api.storage.session.get([titlesKey]))[titlesKey] ?? {};
  }
  async title(sid, value) {
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    const title = [...text].slice(0, 30).join("");
    if (!title || this.titles[sid] === title) return;
    this.titles[sid] = title;
    await this.api.storage.session.set({ [titlesKey]: this.titles });
    await this.shared.relabel(owner(sid));
  }
  get leases() {
    return Object.fromEntries(
      Object.entries(this.shared.leases()).map(([id, lease]) => [
        id,
        { sid: JSON.parse(lease.owner)[1], created: lease.created },
      ]),
    );
  }
  list() {
    return this.shared.list();
  }
  get(id, sid, claim = true) {
    return this.shared.get(Number(id), owner(sid), claim);
  }
  open(url, sid) {
    return this.shared.open(url, owner(sid));
  }
  close(id, sid) {
    return this.shared.close(Number(id), owner(sid));
  }
  finish(sid) {
    return this.shared.finishSession(owner(sid), { completed: true, remaining: 0 });
  }
  closeGroup(sid) {
    return this.shared.closeSession(owner(sid));
  }
  removed(id) {
    return this.shared.removed(id);
  }
}
