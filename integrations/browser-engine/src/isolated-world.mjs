const WORLD = "AgentKit";
const worlds = new WeakMap();

export function worldOf(page) {
  let world = worlds.get(page);
  if (!world) {
    world = new World(page);
    worlds.set(page, world);
  }
  return world;
}

const LOST =
  /Cannot find context with specified id|Execution context was destroyed|Inspected target navigated or closed|Cannot find default execution context|uniqueContextId not found/i;
export const contextLost = (error) => LOST.test(String(error?.message ?? error));

const source = (fn) => (typeof fn === "function" ? fn.toString() : String(fn));

function encode(arg, handles) {
  if (arg instanceof WorldHandle) {
    if (arg.disposed) throw new Error("Handle was released");
    handles.push(arg.objectId);
    return { __agentKitHandle: handles.length - 1 };
  }
  if (arg && typeof arg === "object" && typeof arg.asElement === "function")
    throw new Error("Playwright handles cannot cross into the isolated world; pass a selector");
  if (Array.isArray(arg)) return arg.map((v) => encode(v, handles));
  if (arg && typeof arg === "object")
    return Object.fromEntries(Object.entries(arg).map(([k, v]) => [k, encode(v, handles)]));
  return arg;
}
const REVIVE = `const __revive=v=>v&&typeof v==='object'?(typeof v.__agentKitHandle==='number'&&Object.keys(v).length===1?__h[v.__agentKitHandle]:Array.isArray(v)?v.map(__revive):Object.fromEntries(Object.entries(v).map(([k,x])=>[k,__revive(x)]))):v;`;

function unwrap(response, byValue) {
  if (response.exceptionDetails) {
    const d = response.exceptionDetails;
    throw new Error(
      d.exception?.description || d.exception?.value || d.text || "Isolated script failed",
    );
  }
  return byValue ? response.result.value : response.result;
}

class World {
  constructor(page) {
    this.page = page;
    this.session = null;
    this.context = null;
  }
  cdp() {
    if (!this.session) {
      this.session = this.page.context().newCDPSession(this.page);
      this.session.catch(() => {
        this.session = null;
      });
    }
    return this.session;
  }
  contextId() {
    if (!this.context) {
      this.context = (async () => {
        const cdp = await this.cdp();
        const { frameTree } = await cdp.send("Page.getFrameTree");
        const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
          frameId: frameTree.frame.id,
          worldName: WORLD,
        });
        return executionContextId;
      })();
      this.context.catch(() => {
        this.context = null;
      });
    }
    return this.context;
  }
  async #call(fn, arg, byValue) {
    for (let attempt = 0; ; attempt++) {
      const contextId = await this.contextId();
      const handles = [];
      const encoded = encode(arg, handles);
      try {
        const cdp = await this.cdp();
        const response = await cdp.send("Runtime.callFunctionOn", {
          executionContextId: contextId,
          functionDeclaration: `function(__a,...__h){${REVIVE}return (${source(fn)})(__revive(__a));}`,
          arguments: [{ value: encoded }, ...handles.map((objectId) => ({ objectId }))],
          returnByValue: byValue,
          awaitPromise: true,
        });
        const result = unwrap(response, byValue);
        return byValue ? result : new WorldHandle(this, result, contextId);
      } catch (error) {
        if (attempt === 0 && !handles.length && contextLost(error)) {
          this.context = null;
          continue;
        }
        throw error;
      }
    }
  }
  evaluate(fn, arg) {
    return this.#call(fn, arg, true);
  }
  evaluateHandle(fn, arg) {
    return this.#call(fn, arg, false);
  }
  async release(objectId) {
    if (!objectId) return;
    try {
      await (await this.cdp()).send("Runtime.releaseObject", { objectId });
    } catch {}
  }
}

export class FrameWorld extends World {
  constructor(page, frame, selector) {
    super(page);
    this.frame = frame;
    this.selector = selector;
  }
  cdp() {
    this.session ??= this.page
      .context()
      .newCDPSession(this.frame)
      .then((session) => {
        this.separate = true;
        return session;
      })
      .catch(() => this.page.context().newCDPSession(this.page));
    return this.session;
  }
  async contextId() {
    const cdp = await this.cdp();
    if (this.separate) return super.contextId();
    this.context ??= (async () => {
      const element = await worldOf(this.page).evaluateHandle(
        (selector) => document.querySelector(selector),
        this.selector,
      );
      try {
        const { node } = await element.describe();
        const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
          frameId: node.frameId,
          worldName: WORLD,
        });
        return executionContextId;
      } finally {
        await element.dispose();
      }
    })();
    try {
      return await this.context;
    } catch (error) {
      this.context = null;
      throw error;
    }
  }
  async close() {
    try {
      await (await this.session)?.detach();
    } catch {}
  }
}

export class WorldHandle {
  constructor(world, remote, contextId) {
    this.world = world;
    this.objectId = remote.objectId ?? null;
    this.contextId = contextId;
    this.value = remote.objectId ? undefined : remote.value;
    this.disposed = false;
  }
  async #call(fn, arg, byValue) {
    if (this.disposed) throw new Error("Handle was released");
    if (!this.objectId) throw new Error("Not an object handle");
    const handles = [];
    const encoded = encode(arg, handles);
    const cdp = await this.world.cdp();
    const response = await cdp.send("Runtime.callFunctionOn", {
      objectId: this.objectId,
      functionDeclaration: `function(__a,...__h){${REVIVE}return (${source(fn)})(this,__revive(__a));}`,
      arguments: [{ value: encoded }, ...handles.map((objectId) => ({ objectId }))],
      returnByValue: byValue,
      awaitPromise: true,
    });
    const result = unwrap(response, byValue);
    return byValue ? result : new WorldHandle(this.world, result, this.contextId);
  }
  evaluate(fn, arg) {
    return this.#call(fn, arg, true);
  }
  evaluateHandle(fn, arg) {
    return this.#call(fn, arg, false);
  }
  async describe() {
    const cdp = await this.world.cdp();
    return cdp.send("DOM.describeNode", { objectId: this.objectId });
  }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    await this.world.release(this.objectId);
  }
}
