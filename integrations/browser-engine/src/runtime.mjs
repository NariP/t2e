import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

export class ValueError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValueError";
  }
}
export class DeadlineExceeded extends Error {
  constructor() {
    super("Deadline exceeded");
    this.name = "DeadlineExceeded";
  }
}
export class Cancelled extends Error {
  constructor() {
    super("Request cancelled");
    this.name = "Cancelled";
  }
}
export class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = "AssertionError";
  }
}

export const limits = {
  CONNECT_WAIT_SECONDS: 8,
  ACTION_TIMEOUT: 50,
  TAB_ATTACH_ATTEMPTS: 200,
  PUBLISH_SCROLL_MS: 3000,
  PUBLISH_CLICK_MS: 2000,
};

export const sleep = (seconds) =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds) * 1000));
export const monotonic = () => performance.now() / 1000;
export const now = () => Date.now() / 1000;
export const round2 = (value) => Math.round(value * 100) / 100;

export async function withTimeout(promise, seconds) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new DeadlineExceeded()), seconds * 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function releaseRemote(promise) {
  try {
    await withTimeout(promise, 1);
  } catch {}
}

export function httpUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ValueError("Only ordinary http/https URLs are supported");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    throw new ValueError("Only ordinary http/https URLs are supported");
  }
  return value;
}

const scopes = new AsyncLocalStorage();
export const currentScope = () => scopes.getStore();
export function runScope(scope, fn) {
  return scopes.run(scope, fn);
}
export function newScope(parent = null) {
  return { cancelled: false, held: new Set(), metrics: parent?.metrics ?? {}, parent };
}
export const isCancelled = (scope) => {
  for (let s = scope; s; s = s.parent) if (s.cancelled) return true;
  return false;
};
export function cancelScope(scope) {
  scope.cancelled = true;
  for (const token of [...scope.held]) token.lock.release(token);
}
export function checkpoint() {
  if (isCancelled(currentScope())) throw new Cancelled();
}

export async function cancellable(seconds, fn) {
  const scope = newScope(currentScope() ?? null);
  try {
    return await withTimeout(runScope(scope, fn), seconds);
  } catch (error) {
    if (error instanceof DeadlineExceeded) cancelScope(scope);
    throw error;
  }
}

export class Lock {
  #owner = null;
  #waiters = [];
  get locked() {
    return this.#owner !== null;
  }
  acquire() {
    const scope = currentScope();
    return new Promise((resolve, reject) => {
      const grant = () => {
        if (isCancelled(scope)) {
          this.#next();
          reject(new Cancelled());
          return;
        }
        const token = { lock: this, scope };
        this.#owner = token;
        scope?.held.add(token);
        resolve(token);
      };
      if (this.#owner === null) grant();
      else this.#waiters.push(grant);
    });
  }
  release(token) {
    if (!token || this.#owner !== token) return;
    token.scope?.held.delete(token);
    this.#owner = null;
    this.#next();
  }
  #next() {
    const grant = this.#waiters.shift();
    if (grant) grant();
  }
}

export async function measured(name, operation) {
  const start = performance.now();
  const metrics = currentScope()?.metrics;
  if (metrics) metrics._phase = name;
  let value;
  try {
    value = await operation;
  } finally {
    const current = currentScope()?.metrics;
    if (current) current[name] = round2((current[name] || 0) + performance.now() - start);
  }
  checkpoint();
  return value;
}

export async function timedLock(lock, name, fn) {
  const token = await measured(name, lock.acquire());
  try {
    return await fn();
  } finally {
    lock.release(token);
  }
}

export function setDefault(map, key, factory) {
  if (!map.has(key)) map.set(key, factory());
  return map.get(key);
}

const pageFns = new Map();
export function pageFn(source) {
  if (!pageFns.has(source))
    pageFns.set(
      source,
      Object.assign(() => undefined, { toString: () => source }),
    );
  return pageFns.get(source);
}

const normalize = (value) =>
  String(value ?? "")
    .replace(/​/g, "")
    .replace(/\s+/g, " ")
    .trim();
export async function expectContainText(locator, text, timeoutMs = 5000) {
  const deadline = performance.now() + timeoutMs;
  let actual = null;
  for (;;) {
    const count = await locator.count();
    if (count > 1) throw new Error(`strict mode violation: locator resolved to ${count} elements`);
    if (count === 1) {
      actual = await locator
        .first()
        .textContent({ timeout: Math.max(1, deadline - performance.now()) })
        .catch(() => null);
      if (actual !== null && normalize(actual).includes(normalize(text))) return;
    }
    if (performance.now() >= deadline) {
      throw new AssertionError(
        `Locator expected to contain text '${text}'\nActual value: ${actual}\nCall log:\n  - Expect "to_contain_text" with timeout ${timeoutMs}ms`,
      );
    }
    await sleep(0.1);
  }
}

function pyNumber(value) {
  if (!Number.isFinite(value))
    throw new TypeError("Out of range float values are not JSON compliant");
  if (Number.isInteger(value) && Math.abs(value) < 1e16) return String(value);
  return String(value).replace(/e([+-])(\d)$/, "e$10$2");
}
function pyString(value, ensureAscii) {
  const text = JSON.stringify(value);
  return ensureAscii
    ? text.replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
    : text;
}
export function pyDumps(value, { sortKeys = false, ensureAscii = true } = {}) {
  const walk = (item) => {
    if (item === null || item === undefined) return "null";
    if (item === true) return "true";
    if (item === false) return "false";
    if (typeof item === "number") return pyNumber(item);
    if (typeof item === "string") return pyString(item, ensureAscii);
    if (Array.isArray(item)) return `[${item.map(walk).join(", ")}]`;
    if (item instanceof Set) return walk([...item]);
    if (typeof item === "object") {
      let keys = Object.keys(item).filter((key) => item[key] !== undefined);
      if (sortKeys) keys = keys.sort();
      return `{${keys.map((key) => `${pyString(key, ensureAscii)}: ${walk(item[key])}`).join(", ")}}`;
    }
    throw new TypeError("Object is not JSON serializable");
  };
  return walk(value);
}
export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
