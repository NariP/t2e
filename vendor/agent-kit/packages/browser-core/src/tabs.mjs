import {canonicalUrl, httpUrl} from './protocol.mjs';

function ownerKey(owner) {
  if (!owner || !['clientId', 'sessionId'].every(key =>
    typeof owner[key] === 'string' && owner[key].length > 0 && owner[key].length <= 200)) {
    throw new Error('A trusted client and session identity are required');
  }
  return JSON.stringify([owner.clientId, owner.sessionId]);
}

// One instance per profile broker. The broker must authenticate callers before use.
export class Tabs {
  #leases = {};
  #groups = {};
  #queue = Promise.resolve();
  constructor({api, storageKey = 'agent-kit-tabs-v1', groupLabel = 'Agent task', siteAccess = 'optional-host', allowBlank = false} = {}) {
    if (!api) throw new Error('A browser API adapter is required');
    if(!['optional-host','debugger'].includes(siteAccess))throw Error('Invalid site access policy');
    this.siteAccess=siteAccess;this.allowBlank=allowBlank;
    this.api = api;
    this.storageKey = storageKey;
    this.groupLabel = groupLabel;
  }
  #serial(fn) {
    const next = this.#queue.then(fn);
    this.#queue = next.catch(() => {});
    return next;
  }
  // A tab created without windowId lands in the last-focused window. When that is not a browser
  // window (an installed app, a popup, DevTools) Chrome opens a new window on every call.
  // So a task tab goes beside the tabs already leased (this owner's first), else into the
  // last-focused normal window. Hosts without the windows API keep Chrome's default.
  async #normal(id) {
    try { return (await this.api.windows.get(id)).type === 'normal'; } catch { return false; }
  }
  async #home(key) {
    const ids = Object.keys(this.#leases).map(Number)
      .sort((a, b) => (this.#leases[b].owner === key) - (this.#leases[a].owner === key));
    for (const id of ids) {
      try {
        const {windowId} = await this.api.tabs.get(id);
        if (windowId !== undefined && await this.#normal(windowId)) return windowId;
      } catch {}
    }
    try {
      const last = await this.api.windows.getLastFocused({windowTypes: ['normal']});
      if (last?.type === 'normal') return last.id;
    } catch {}
    return undefined;
  }
  async #persist() {
    await this.api.storage.session.set({[this.storageKey]: {leases: this.#leases, groups: this.#groups}});
  }
  restore() {
    return this.#serial(async () => {
      const state = (await this.api.storage.session.get([this.storageKey]))[this.storageKey];
      this.#leases = state?.leases ?? {};
      this.#groups = state?.groups ?? {};
    });
  }
  // Copy-only view: hosts cannot mutate leases outside the broker queue.
  leases() { return structuredClone(this.#leases); }
  migrateLegacy(state, clientId) {
    return this.#serial(async () => {
      const existing=(await this.api.storage.session.get([this.storageKey]))[this.storageKey];
      if(existing)return;
      for(const [id,lease] of Object.entries(state.leases || {})) {
        if(!/^\d+$/.test(id)||typeof lease.sid!=='string'||typeof lease.created!=='boolean')throw Error('Invalid legacy lease');
        this.#leases[id]={owner:ownerKey({clientId,sessionId:lease.sid}),created:lease.created};
      }
      for(const [sid,id] of Object.entries(state.groups || {})) {
        if(!Number.isInteger(id))throw Error('Invalid legacy group');
        this.#groups[ownerKey({clientId,sessionId:sid})]=id;
      }
      await this.#persist();
    });
  }
  removed(id) {
    return this.#serial(async()=>{delete this.#leases[id];await this.#persist();});
  }
  async list() {
    const result=[];
    for(const tab of await this.api.tabs.query({})) {
      try { await this.#permitted(tab.url);result.push({id:tab.id,title:tab.title,url:tab.url,owner:this.#leases[tab.id]?.owner ?? null}); } catch {}
    }
    return result;
  }
  get(id,owner,claim=true) {
    const key=ownerKey(owner);
    return this.#serial(async()=>{
      const tab=await this.#get(id,key);
      if(claim&&!this.#leases[id]){this.#leases[id]={owner:key,created:false};await this.#persist();}
      return tab;
    });
  }
  async #permitted(value) {
    // A tab that was just created reports an empty URL until its first commit.
    if(this.allowBlank&&(value==='about:blank'||value===''||value===undefined))return;
    const url = httpUrl(value);
    if (this.siteAccess !== 'debugger' && !await this.api.permissions.contains({origins: [url.origin + '/*']})) {
      throw new Error('Site access has not been granted');
    }
  }
  async #get(id, key) {
    if (!Number.isInteger(id)) throw new Error('An explicit tab ID is required');
    const tab = await this.api.tabs.get(id);
    await this.#permitted(tab.url || tab.pendingUrl);
    if (this.#leases[id] && this.#leases[id].owner !== key) throw new Error('Tab belongs to another session');
    return tab;
  }
  open(url, owner) {
    const key = ownerKey(owner);
    return this.#serial(async () => {
      await this.#permitted(url);
      const existing = (await this.api.tabs.query({})).find(tab => {
        try {
          return canonicalUrl(tab.url) === canonicalUrl(url) &&
            (!this.#leases[tab.id] || this.#leases[tab.id].owner === key);
        } catch { return false; }
      });
      if (existing) {
        await this.#get(existing.id, key);
        if (!this.#leases[existing.id]) this.#leases[existing.id] = {owner: key, created: false};
        await this.#persist();
        return {id: existing.id, reused: true};
      }
      const windowId = await this.#home(key);
      const tab = await this.api.tabs.create({url, active: false, ...(windowId !== undefined ? {windowId} : {})});
      this.#leases[tab.id] = {owner: key, created: true};
      await this.#persist();
      let groupError;
      try {
        let groupId = this.#groups[key];
        if (groupId !== undefined) {
          try { await this.api.tabGroups.get(groupId); } catch { groupId = undefined; }
        }
        groupId = await this.api.tabs.group({tabIds: [tab.id], ...(groupId !== undefined ? {groupId} : {})});
        this.#groups[key] = groupId;
        await this.api.tabGroups.update(groupId, {title: typeof this.groupLabel === 'function' ? this.groupLabel(owner) : this.groupLabel, color: 'pink'});
        await this.#persist();
      } catch { groupError = 'group_unavailable'; }
      return {id: tab.id, reused: false, ...(groupError ? {groupError} : {})};
    });
  }
  release(id, owner) {
    const key = ownerKey(owner);
    return this.#serial(async () => {
      await this.#get(id, key);
      if (this.#leases[id]?.owner === key) delete this.#leases[id];
      await this.#persist();
      return {released: true};
    });
  }
  close(id, owner) {
    const key = ownerKey(owner);
    return this.#serial(async () => {
      await this.#get(id, key);
      if (!this.#leases[id]?.created) throw new Error('Borrowed user tabs must be released, not closed');
      await this.api.tabs.remove(id);
      delete this.#leases[id];
      await this.#persist();
      return {closed: true};
    });
  }
  finishSession(owner, completion) {
    const key = ownerKey(owner);
    if (completion?.completed !== true || completion?.remaining !== 0) {
      return Promise.reject(new Error('Whole-task completion with no remaining work is required'));
    }
    return this.#serial(() => this.#closeOwned(key));
  }
  // User-requested cleanup of one session's group. Unlike finishSession this does
  // not assert task completion; it only closes tabs this session created.
  closeSession(owner) {
    const key = ownerKey(owner);
    return this.#serial(() => this.#closeOwned(key));
  }
  // Re-apply the host's label to this session's existing group (e.g. after a rename).
  relabel(owner) {
    const key = ownerKey(owner);
    return this.#serial(async () => {
      const groupId = this.#groups[key];
      if (groupId === undefined) return {relabeled: false};
      try {
        await this.api.tabGroups.update(groupId, {title: typeof this.groupLabel === 'function' ? this.groupLabel(owner) : this.groupLabel});
        return {relabeled: true};
      } catch { return {relabeled: false}; }
    });
  }
  async #closeOwned(key) {
    {
      const closed = [], released = [], errors = [];
      // Query failure does not mean every tab was closed. Preserve leases on failure.
      const ids = new Set((await this.api.tabs.query({})).map(tab => tab.id));
      for (const [rawId, lease] of Object.entries(this.#leases)) {
        if (lease.owner !== key) continue;
        const id = Number(rawId);
        if (lease.created && ids.has(id)) {
          try { await this.api.tabs.remove(id); closed.push(id); }
          catch { errors.push({id, code: 'close_failed'}); continue; }
        } else if (!lease.created) released.push(id);
        delete this.#leases[id];
      }
      if (!Object.values(this.#leases).some(lease => lease.owner === key)) delete this.#groups[key];
      await this.#persist();
      return {closed, released, errors};
    }
  }
}
