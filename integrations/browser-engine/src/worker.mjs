import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { DiscoveryNeedsObservation, pointTarget, validateNavigation } from "./batch-navigation.mjs";
import { safeBrowserError } from "./browser-errors.mjs";
import { attention, checkChallenge, readChallenge } from "./challenges.mjs";
import { UNSAVED } from "./dom-observation.mjs";
import { validSelector } from "./dom-selectors.mjs";
import { FIND_OPS, NAV_OPS, READ_OPS, executeSteps, validateSteps } from "./executor.mjs";
import { inspectDom } from "./inspection.mjs";
import { worldOf } from "./isolated-world.mjs";
import { LearningRun, SkillStore } from "./learned-skills.mjs";
import { BatchStore } from "./learning-batch.mjs";
import { loginCode } from "./login-code.mjs";
import { ExpiredReference, ObservationProtocol, responseMode } from "./observation-protocol.mjs";
import {
  PrivateField,
  TargetMismatch,
  capture,
  observedTarget,
  snapshotOptions,
  validateDocument,
  validateTarget,
} from "./observation.mjs";
import { FrameInputs, observePrivateFields } from "./private-frames.mjs";
import { procedureStore, semanticStep } from "./procedure-trace.mjs";
import { createProfileTab } from "./profile-tabs.mjs";
import { publicationStatus, publishOnce } from "./publication.mjs";
import {
  AssertionError,
  Cancelled,
  DeadlineExceeded,
  Lock,
  ValueError,
  cancellable,
  currentScope,
  expectContainText,
  httpUrl,
  measured,
  monotonic,
  newScope,
  pageFn,
  releaseRemote,
  round2,
  runScope,
  setDefault,
  sleep,
  timedLock,
  withTimeout,
} from "./runtime.mjs";
import { MAX_BYTES, MAX_SIDE, boundedPng, pngSize } from "./screenshot.mjs";
import { SelectorMemory } from "./selector-memory.mjs";
import { WorkTabs } from "./work-tabs.mjs";

export const CONNECT_TIMEOUT_MS = 300000;
export const CONNECT_WAIT_SECONDS = 8;
export const CONTROL_TIMEOUT = 35;
export const ACTION_TIMEOUT = 50;
export const limits = { CONNECT_WAIT_SECONDS, ACTION_TIMEOUT };
const READ_ACTIONS = new Set([
  "tabs",
  "snapshot",
  "find",
  "inspect",
  "read",
  "screen",
  "publication_status",
  "skills",
]);
const READONLY_ACTIONS = new Set([
  "snapshot",
  "screen",
  "inspect",
  "read",
  "find",
  "publication_status",
  "skills",
]);

const keyOf = (endpoint, context, sid) => JSON.stringify([endpoint, context, sid]);
const endpointOf = (key) => JSON.parse(key)[0];
const has = (object, key) =>
  object !== null &&
  typeof object === "object" &&
  Object.prototype.hasOwnProperty.call(object, key);
const byteLength = (value) => Buffer.byteLength(JSON.stringify(value));

function tabArguments(given) {
  const { target, ...args } = given || {};
  if (target !== undefined && !("tabId" in args)) args.tabId = target;
  if ("tabId" in args) args.tabId = String(args.tabId);
  return args;
}

const LOCATORS = new Set(["selector", "ref", "refs", "scope", "inputId"]);
function redactResult(value, patterns) {
  if (!patterns?.length) return value;
  if (typeof value === "string") {
    return patterns.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), value);
  }
  if (Array.isArray(value)) return value.map((v) => redactResult(v, patterns));
  if (value && typeof value === "object") {
    const clean = {};
    for (const [key, v] of Object.entries(value)) {
      if (
        [
          "image",
          "revision",
          "targetId",
          "selectedTabId",
          "metrics",
          "status",
          "ticket",
          "mimeType",
          "type",
          "op",
          "role",
        ].includes(key)
      )
        clean[key] = v;
      else if (LOCATORS.has(key))
        clean[key] = redactResult(
          v,
          patterns.filter((text) => text.length >= 4),
        );
      else clean[key] = redactResult(v, patterns);
    }
    return clean;
  }
  return value;
}

export class Service {
  constructor(playwright) {
    this.pw = playwright;
    this.connections = new Map();
    this.connectTasks = new Map();
    this.pageLocks = new Map();
    this.sessionLocks = new Map();
    this.selected = new Map();
    this.snapshots = new Map();
    this.views = new Map();
    this.focusSessions = new Map();
    this.extensionBrowsers = new WeakSet();
    this.selectorMemory = new SelectorMemory();
    this.workTabs = new WorkTabs();
    this.codeTabs = new Map();
    this.frameInputs = new FrameInputs();
    this.codeWatchers = new Map();
  }

  async connection(endpoint, req = null) {
    let p;
    try {
      p = new URL(endpoint);
    } catch {
      p = null;
    }
    if (
      !p ||
      p.protocol !== "ws:" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(p.hostname) ||
      !p.port ||
      p.username ||
      p.password ||
      p.search ||
      p.hash ||
      !p.pathname.startsWith("/devtools/browser")
    ) {
      throw new ValueError("Only the registered local Chrome endpoint is accepted");
    }
    const browser = this.connections.get(endpoint);
    if (browser?.isConnected()) return browser;
    let task = this.connectTasks.get(endpoint);
    if (!task) {
      const state = { cancelled: false };
      let cancel;
      const cancelled = new Promise((_, reject) => {
        cancel = () => {
          state.cancelled = true;
          reject(new Cancelled());
        };
      });
      task = Promise.race([this.#connect(endpoint, req, state), cancelled]);
      task.cancel = cancel;
      task.done = false;
      task.then(
        () => {
          task.done = true;
        },
        () => {
          task.done = true;
        },
      );
      this.connectTasks.set(endpoint, task);
    }
    try {
      return await withTimeout(task, limits.CONNECT_WAIT_SECONDS);
    } catch (error) {
      if (error instanceof DeadlineExceeded) {
        throw new ValueError(
          "Waiting for Chrome. Keep the existing connection request. Check status again without requesting approval or restarting the app. No page action has run.",
        );
      }
      if (this.connectTasks.get(endpoint) === task) this.connectTasks.delete(endpoint);
      if (req?.extensionTransport)
        throw new ValueError(
          "The Chrome extension disconnected. Check the extension connection in the same organization. Remote debugging approval is unnecessary. Verify the result before resending changes.",
        );
      throw new ValueError(
        "Chrome disconnected. Reconnect with the registered profile. Chrome may ask for approval again. Verify the result before resending changes.",
      );
    }
  }

  async #connect(endpoint, req, state = { cancelled: false }) {
    const local = Boolean(req?.extensionTransport);
    const browser = await this.pw.chromium.connectOverCDP(endpoint, {
      timeout: CONNECT_TIMEOUT_MS,
      isLocal: local,
    });
    if (state.cancelled) {
      await releaseRemote(browser.close?.());
      throw new Cancelled();
    }
    if (local) this.extensionBrowsers.add(browser);
    this.connections.set(endpoint, browser);
    this.connectTasks.delete(endpoint);
    return browser;
  }

  async close() {
    for (const clear of this.codeWatchers.values()) clear();
    const tasks = [...this.connectTasks.values()];
    this.connectTasks.clear();
    for (const task of tasks) task.cancel?.();
    await Promise.allSettled(tasks);
  }

  async targets(browser, { registration = false } = {}) {
    const cdp = await browser.newBrowserCDPSession();
    try {
      let tabs = (await withTimeout(cdp.send("Target.getTargets"), 5)).targetInfos;
      let contexts = (await withTimeout(cdp.send("Target.getBrowserContexts"), 5))
        .browserContextIds;
      const pages = tabs.filter((t) => t.type === "page");
      contexts = [...new Set([...contexts, ...pages.map((t) => t.browserContextId ?? "default")])];
      tabs = pages.filter(
        (t) =>
          t.url === "about:blank" ||
          t.url.startsWith("http://") ||
          t.url.startsWith("https://") ||
          (registration && t.url.startsWith("chrome://")),
      );
      for (const t of tabs) t.browserContextId ??= "default";
      return [tabs, contexts];
    } finally {
      await releaseRemote(cdp.detach());
    }
  }

  focus(browser) {
    return setDefault(this.focusSessions, browser, () => new Map());
  }

  async pageFor(browser, target) {
    for (const [b, sessions] of [...this.focusSessions]) {
      for (const [t, [page, cdp]] of [...sessions]) {
        if (page.isClosed() || !b.isConnected()) {
          sessions.delete(t);
          try {
            await releaseRemote(cdp.detach());
          } catch {}
        }
      }
    }
    const cached = this.focus(browser).get(target);
    if (cached) return cached[0];
    const extension = this.extensionBrowsers.has(browser);
    if (extension) {
      const root = await browser.newBrowserCDPSession();
      try {
        await root.send("AgentKit.attach", { targetId: target });
      } finally {
        await releaseRemote(root.detach());
      }
    }
    for (let attempt = 0; attempt < (extension ? 50 : 1); attempt++) {
      for (const context of browser.contexts()) {
        for (const page of context.pages()) {
          if (page.isClosed()) continue;
          const cdp = await context.newCDPSession(page);
          let retained = false;
          try {
            const info = (await cdp.send("Target.getTargetInfo")).targetInfo;
            if (info.targetId === target) {
              this.focus(browser).set(target, [page, cdp]);
              retained = true;
              return page;
            }
          } finally {
            if (!retained) await releaseRemote(cdp.detach());
          }
        }
      }
      if (extension) await sleep(0.02);
    }
    throw new ValueError("Selected tab closed; inspect tabs or explicitly reopen");
  }

  async activePage(browser, target, action, fn) {
    const cdp = this.focus(browser).get(target)[1];
    const enabled = ["execute", "publish", "upload", "screen"].includes(action);
    try {
      if (enabled) await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      return await fn();
    } finally {
      if (enabled) {
        try {
          await withTimeout(cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false }), 1);
        } catch {
          this.focus(browser).delete(target);
          await releaseRemote(cdp.detach());
        }
      }
    }
  }

  async snapshot(key, page, target, wanted = null, { req = null, baseRevision = null } = {}) {
    const options = wanted || snapshotOptions({});
    await this.fitViewport(page);
    const [raw, fingerprint, guard] = await measured("snapshotMs", capture(page, options));
    const state = redactResult(raw, this.protectedValues(target));
    const previous = this.snapshots.get(key);
    if (previous) await releaseRemote(previous[3].dispose());
    const revision = randomUUID();
    this.snapshots.set(key, [target, revision, fingerprint, guard, options]);
    this.selected.set(key, [target, state.url]);
    const privacy = await this.privateFields(page, target);
    if (options.view) {
      const protocol = this.views.get(key) ?? new ObservationProtocol();
      this.views.delete(key);
      this.views.set(key, protocol);
      while (this.views.size > 128) this.views.delete(this.views.keys().next().value);
      return {
        revision,
        targetId: target,
        ...protocol.encode(state, revision, target, { baseRevision }),
        ...privacy,
        ...attention(state.securityChallenge),
      };
    }
    this.views.delete(key);
    const hints = await this.selectorMemory.hints([...JSON.parse(key), target], guard);
    let skills = [];
    if (req?.browserSkillsRoot && req?.org) {
      try {
        const store = new SkillStore(req.browserSkillsRoot);
        skills = store.list(SkillStore.scope(req, page.url()));
      } catch {}
    }
    return {
      learnedSkills: skills,
      revision,
      targetId: target,
      page: state,
      ...privacy,
      ...attention(state.securityChallenge),
      rememberedSelectors: hints,
      guidance:
        "Reuse rememberedSelectors only with this fresh revision; they are verified hints, not authorization. Use scope for a specific region or detail:full if truncated. Use inspect for live DOM reading. Batch known steps in execute and verify with assert/text; new menus need another snapshot. evaluate needs this document revision. navigate and owned-tab cleanup need no revision.",
      fileInputs: state.controls.filter((x) => x.type === "file"),
    };
  }

  async privateFields(page, target) {
    if (!page.url().startsWith("https:")) return {};
    const fields = await observePrivateFields(page);
    if (!fields.length) return {};
    return {
      privateFields: {
        address: new URL(page.url()).origin,
        fields: redactResult(fields, this.protectedValues(target)),
      },
    };
  }

  async fitViewport(page) {
    if (!this.extensionBrowsers.has(page.context().browser())) return;
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("AgentKit.fitViewport");
    } catch {
    } finally {
      await releaseRemote(cdp.detach());
    }
  }

  async screenSnapshot(key, page, target, req = null) {
    const result = await this.snapshot(
      key,
      page,
      target,
      { detail: "full", scope: null, view: "visual" },
      { req },
    );
    result.page = Object.fromEntries(
      Object.entries(result.page).filter(([k]) =>
        ["url", "title", "securityChallenge", "view"].includes(k),
      ),
    );
    this.views.delete(key);
    const guard = this.snapshots.get(key)[3];
    result.screen = await guard.evaluate((g) => g.initScreen());
    const cdp = await page.context().newCDPSession(page);
    let png;
    const masked = this.codeTabs.has(target);
    try {
      if (masked) {
        await worldOf(page).evaluate(loginCode, { action: "code_screen" });
        await this.frameInputs.each(target, { action: "code_screen" });
      }
      png = await boundedPng((method, params) => cdp.send(method, params));
    } finally {
      if (masked) {
        await releaseRemote(worldOf(page).evaluate(loginCode, { action: "code_restore" }));
        await this.frameInputs.each(target, { action: "code_restore" });
      }
      await releaseRemote(cdp.detach());
    }
    const [width, height] = pngSize(png);
    Object.assign(result.screen, {
      imageWidth: width,
      imageHeight: height,
      coordinateSpace: "image pixels",
    });
    await guard.evaluate((g, size) => g.setScreenSize(size), { width, height });
    result.image = { mimeType: "image/png", data: png.toString("base64") };
    return result;
  }

  async visualRecovery(key, page, target, req, results, step, searchInfo) {
    const recovery = {
      status: "needs_visual_target",
      results,
      resumeFromStep: step,
      search: searchInfo,
      guidance:
        "Inspect the attached fresh image. Use inspect with x/y and this revision to identify the target, then execute only the remaining steps. Completed steps must not be replayed. If offscreen, inspect a scroll container and scroll it. If ambiguous, resolve the ambiguity before clicking. A screenshot is not completion evidence.",
    };
    try {
      const observed = await this.screenSnapshot(key, page, target, req);
      if ("candidates" in searchInfo)
        observed.page.lookup = { ...searchInfo, beforeRecoveryScreen: true };
      return { ...observed, ...recovery };
    } catch {
      return {
        ...recovery,
        needsSnapshot: true,
        guidance:
          "Discovery did not click its target. Completed steps are listed and must not be replayed. The recovery screenshot was unavailable; read screen before continuing.",
      };
    }
  }

  protectedValues(target) {
    return this.codeTabs
      .get(target)
      ?.flatMap((entry) => entry.patterns)
      .sort((a, b) => b.length - a.length);
  }

  async refreshSecrets(page, target) {
    const saved = this.codeTabs.get(target);
    if (!saved) return false;
    const guard = { action: "code_guard" };
    const inside = await this.frameInputs.each(target, guard);
    const ids = [...(await worldOf(page).evaluate(loginCode, guard)), ...inside.flat()];
    if (saved !== this.codeTabs.get(target)) return this.codeTabs.has(target);
    const remaining = saved.filter((entry) => ids.includes(entry.id));
    if (!remaining.length) this.codeWatchers.get(target)?.();
    else if (remaining.length !== saved.length) this.codeTabs.set(target, remaining);
    return remaining.length > 0;
  }

  watchSecrets(page, target) {
    if (this.codeWatchers.has(target)) return;
    const refresh = () => releaseRemote(this.refreshSecrets(page, target));
    const changed = (frame) => {
      if (frame === page.mainFrame()) void refresh();
    };
    const timer = setInterval(refresh, 3000);
    timer.unref();
    const clear = () => {
      clearInterval(timer);
      this.codeTabs.delete(target);
      this.codeWatchers.delete(target);
      void this.frameInputs.clear(target);
      page.off("close", clear);
      page.off("framenavigated", changed);
    };
    this.codeWatchers.set(target, clear);
    page.once("close", clear);
    page.on("framenavigated", changed);
  }

  async handle(request) {
    const args = request.args ?? {};
    const selected = this.selected.get(
      keyOf(request.endpoint, request.browserContextId, request.sid),
    )?.[0];
    const target = String(args.tabId ?? args.target ?? selected);
    const before = this.protectedValues(target);
    const patterns = () =>
      args.action === "tabs"
        ? [...this.codeTabs.keys()].flatMap((id) => this.protectedValues(id))
        : (before ?? this.protectedValues(target));
    try {
      const result = await this.dispatch(request);
      return redactResult(result, patterns());
    } catch (error) {
      const secrets = patterns();
      if (secrets) throw new ValueError(redactResult(String(error.message), secrets));
      throw error;
    }
  }

  async dispatch(request) {
    const req = request.extensionTransport
      ? { ...request, args: tabArguments(request.args) }
      : request;
    if (req.control === "ping") return { responsive: true };
    if (req.control === "connection_state") {
      const browser = this.connections.get(req.endpoint);
      const pending = this.connectTasks.get(req.endpoint);
      return {
        connected: Boolean(browser?.isConnected()),
        connecting: Boolean(pending && !pending.done),
      };
    }
    if (req.args?.action === "learning_flush") {
      const { finishBatch } = await import("./learning-batch.mjs");
      const report = finishBatch(req);
      try {
        report.procedures =
          procedureStore(req)?.finish(req, req.args.runStatus === "completed") ?? [];
      } catch {
        report.procedures = [];
      }
      return report;
    }
    const scope = newScope();
    const metrics = scope.metrics;
    const start = performance.now();
    const action = req.args?.action;
    const read = READ_ACTIONS.has(action);
    const pageLimit = read ? Math.min(limits.ACTION_TIMEOUT, 15) : limits.ACTION_TIMEOUT;
    const limit = req.control ? CONTROL_TIMEOUT : pageLimit;
    return runScope(scope, async () => {
      try {
        let result;
        try {
          result = await cancellable(limit, () => this.#handle(req));
        } catch (error) {
          if (!(read && req.extensionTransport && this.transportDropped(req.endpoint, error)))
            throw error;
          await this.dropConnection(req.endpoint);
          await sleep(0.3);
          metrics.transportRetried = true;
          result = await cancellable(limit, () => this.#handle(req));
        }
        Reflect.deleteProperty(metrics, "_ownsSession");
        Reflect.deleteProperty(metrics, "_phase");
        metrics.totalMs = round2(performance.now() - start);
        metrics.payloadBytes = byteLength(result);
        return { ...result, metrics };
      } catch (error) {
        if (!(error instanceof DeadlineExceeded || error instanceof Cancelled)) throw error;
        const key = keyOf(req.endpoint, req.browserContextId, req.sid);
        const saved = metrics._ownsSession ? this.snapshots.get(key) : null;
        if (saved) {
          this.snapshots.delete(key);
          await releaseRemote(saved[3].dispose());
        }
        if (req.extensionTransport) {
          const phase = metrics._phase ?? "page";
          if (read && ["snapshot", "find", "inspect", "screen"].includes(action)) {
            try {
              return await withTimeout(this.fallbackScreen(req, phase), 5);
            } catch {}
          }
          if (read)
            throw new ValueError(
              `Page read timed out (phase: ${phase}). The tab list and page respond separately. This read did not click or type. Check the tab and unsaved work before using reload on the same tab.`,
            );
          throw new ValueError(
            `Page action timed out (phase: ${phase}). Some changes may have run. Read the result before retrying. Use reload to refresh without repeating the action.`,
          );
        }
        throw new ValueError(
          "Chrome timed out. Check for an approval prompt or a stalled tab. Some changes may have run. Read the new screen before resending.",
        );
      }
    });
  }

  transportDropped(endpoint, error) {
    if (
      error instanceof ValueError ||
      error instanceof DeadlineExceeded ||
      error instanceof Cancelled
    )
      return false;
    const browser = this.connections.get(endpoint);
    return (
      !browser?.isConnected() ||
      /Extension connection changed|has been closed|Target closed|Session closed|Connection closed/i.test(
        String(error?.message ?? ""),
      )
    );
  }

  async dropConnection(endpoint) {
    const browser = this.connections.get(endpoint);
    this.connections.delete(endpoint);
    if (browser) {
      this.focusSessions.delete(browser);
      await withTimeout(browser.close(), 2).catch(() => {});
    }
  }

  async fallbackScreen(req, phase) {
    const browser = this.connections.get(req.endpoint);
    if (!browser || !this.extensionBrowsers.has(browser))
      throw new ValueError("No extension screenshot transport");
    const key = keyOf(req.endpoint, req.browserContextId, req.sid);
    const target = req.args?.tabId || this.selected.get(key)?.[0];
    if (!target || this.codeTabs.has(target)) throw new ValueError("No unmasked target");
    const root = await browser.newBrowserCDPSession();
    let png;
    try {
      png = Buffer.from(
        (await root.send("AgentKit.captureScreenshot", { targetId: target })).data,
        "base64",
      );
      const [w, h] = pngSize(png);
      if (Math.max(w, h) > MAX_SIDE || png.length > MAX_BYTES) {
        const scale = Math.min(MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_BYTES / png.length));
        png = Buffer.from(
          (await root.send("AgentKit.captureScreenshot", { targetId: target, scale })).data,
          "base64",
        );
      }
    } finally {
      await releaseRemote(root.detach());
    }
    const [width, height] = pngSize(png);
    return {
      targetId: target,
      observationOnly: true,
      needsSnapshot: true,
      image: { mimeType: "image/png", data: png.toString("base64") },
      screen: { imageWidth: width, imageHeight: height },
      recovery: { reason: "page_read_timeout", phase, method: "extension_screenshot" },
      guidance:
        "DOM reading timed out; this image bypassed DOM traversal. It is observation only, not an input authorization or completion proof. Use a targeted fresh read to obtain usable refs. If the page is stuck, an explicitly authorized reload keeps this tab; never replay completed writes.",
    };
  }

  async readBatch(page, args) {
    const steps = args.steps;
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 16)
      throw new ValueError(
        'read needs 1–16 steps: {"op":"text|inspect|wait|assert","selector":...}. Nothing was read.',
      );
    const fields = {
      text: ["timeoutMs"],
      inspect: ["ancestors"],
      wait: ["timeoutMs", "state"],
      assert: ["timeoutMs", "text"],
    };
    steps.forEach((s, index) => {
      if (!s || typeof s !== "object" || !(s.op in fields))
        throw new ValueError(
          `Invalid read step ${index}: op must be text, inspect, wait or assert. Nothing was read.`,
        );
      if (!validSelector(s.selector))
        throw new ValueError(`Read step ${index} needs a CSS selector or observed reference`);
      if (Object.keys(s).some((k) => !["op", "selector", ...fields[s.op]].includes(k)))
        throw new ValueError(`Unsupported field in read step ${index}`);
      const t = s.timeoutMs ?? 2000;
      if (!Number.isInteger(t) || t < 100 || t > 8000)
        throw new ValueError("Read step timeout must be 100–8000ms");
      if (
        s.op === "wait" &&
        !["visible", "hidden", "attached", "detached"].includes(s.state ?? "visible")
      )
        throw new ValueError("wait state must be visible, hidden, attached or detached");
      if (
        s.op === "assert" &&
        (typeof s.text !== "string" || s.text.length < 1 || s.text.length > 2000)
      )
        throw new ValueError("assert needs text of 1–2000 characters");
    });
    const deadline = monotonic() + 12;
    const results = [];
    for (const [index, s] of steps.entries()) {
      const remaining = deadline - monotonic();
      if (remaining < 0.2) {
        results.push({ step: index, error: "not_run_time_limit" });
        continue;
      }
      const timeout = Math.min(s.timeoutMs ?? 2000, remaining * 1000);
      try {
        if (s.op === "inspect") {
          results.push({
            step: index,
            page: await withTimeout(inspectDom(page, s), timeout / 1000),
          });
          continue;
        }
        const loc = page.locator(s.selector);
        if (s.op === "text")
          results.push({ step: index, text: (await loc.innerText({ timeout })).slice(0, 8000) });
        else if (s.op === "wait") {
          await loc.waitFor({ state: s.state ?? "visible", timeout });
          results.push({ step: index, status: "reached" });
        } else {
          await expectContainText(loc, s.text, timeout);
          results.push({ step: index, status: "verified" });
        }
      } catch (error) {
        if (error instanceof DeadlineExceeded || error instanceof AssertionError)
          results.push({ step: index, error: "not_met_within_timeout" });
        else
          results.push({
            step: index,
            error: /Timeout/.test(error?.name ?? "") ? "timeout" : "missing_or_ambiguous_target",
          });
      }
    }
    const challenge = await readChallenge(page);
    return {
      readOnly: true,
      results,
      securityChallenge: challenge,
      ...attention(challenge),
      guidance:
        "Read results only; nothing was clicked or typed and the current revision is unchanged. A failed item means that one condition was not observed, not that the page is broken.",
    };
  }

  async #handle(req) {
    const endpoint = req.endpoint;
    const browser = await measured("connectionMs", this.connection(endpoint, req));
    let [tabs, contexts] = await measured(
      "tabsMs",
      this.targets(browser, { registration: ["status", "discover", "bind"].includes(req.control) }),
    );
    if (req.control) {
      if (["profile_identity", "resolve_profile"].includes(req.control))
        throw new ValueError(
          "Legacy profile identification is not available; Chrome is connected through the paired extension",
        );
      if (req.control === "bind" && !tabs.some((t) => t.targetId === req.target))
        throw new ValueError("Requested tab is not present");
      const visibleTabs =
        req.control === "status" ? tabs.filter((t) => !t.url.startsWith("chrome://")) : tabs;
      return {
        tabs: visibleTabs,
        contexts,
        profileWindows: [...new Set(tabs.map((t) => t.browserContextId))].sort(),
        engine: "playwright",
      };
    }
    let args = req.args;
    if (
      req.observationProtocol === 2 &&
      ["snapshot", "find", "open", "reopen"].includes(args.action) &&
      !has(args, "view") &&
      args.detail !== "full"
    ) {
      args = { ...args, view: "controls" };
    }
    const mode = responseMode(args);
    if (
      has(args, "observe") &&
      (args.observe === null || typeof args.observe !== "object" || Array.isArray(args.observe))
    )
      throw new ValueError("observe must be a snapshot options object");
    const action = args.action;
    const contextId = req.browserContextId;
    if (!contextId || !contexts.includes(contextId))
      throw new ValueError("Registered Chrome profile unavailable; do not choose another profile");
    tabs = tabs.filter((t) => t.browserContextId === contextId);
    const key = keyOf(endpoint, contextId, req.sid);
    try {
      args = (this.views.get(key) ?? new ObservationProtocol()).resolve(args);
    } catch (error) {
      if (!(error instanceof ExpiredReference)) throw error;
      const selected = this.selected.get(key)?.[0] ?? null;
      if (
        action !== "execute" ||
        !selected ||
        (has(args, "tabId") ? args.tabId : selected) !== selected
      )
        throw error;
      const fresh = await this.#handle({
        ...req,
        args: { action: "snapshot", view: "controls", tabId: selected },
      });
      return {
        ...fresh,
        notExecuted: true,
        results: [],
        recovery: {
          reason: "expired_reference",
          next: "No steps from this request ran. Use the fresh revision and refs above for ONLY the still-unfinished actions. Do not repeat actions completed by an earlier request.",
        },
      };
    }
    if (action === "tabs") {
      return {
        tabs,
        selectedTabId: this.selected.get(key)?.[0] ?? null,
        ownedWorkTabIds: [...this.workTabs.state(req, tabs)[0]].sort(),
        guidance:
          "Reuse an existing matching tab. Call finish_tab for completed owned tabs; original user tabs are kept.",
      };
    }
    const readTarget = args.tabId;
    if (
      action === "inspect" &&
      !this.codeTabs.has(readTarget) &&
      !has(args, "x") &&
      !has(args, "y") &&
      readTarget &&
      readTarget !== (this.selected.get(key)?.[0] ?? null)
    ) {
      if (!tabs.some((t) => t.targetId === readTarget))
        throw new ValueError("Requested inspection tab is not in the registered profile");
      const page = await this.pageFor(browser, readTarget);
      return timedLock(
        setDefault(this.pageLocks, JSON.stringify([endpoint, readTarget]), () => new Lock()),
        "tabQueueMs",
        async () => {
          const state = await inspectDom(page, args);
          const challenge = await readChallenge(page);
          return {
            readOnly: true,
            targetId: readTarget,
            page: state,
            securityChallenge: challenge,
            ...attention(challenge),
          };
        },
      );
    }
    return timedLock(
      setDefault(this.sessionLocks, key, () => new Lock()),
      "sessionQueueMs",
      () => this.#session(req, browser, tabs, contextId, key, args, mode),
    );
  }

  async #session(req, browser, tabs, contextId, key, args, mode) {
    const endpoint = req.endpoint;
    const action = args.action;
    currentScope().metrics._ownsSession = true;
    await this.selectorMemory.prune();
    if (["decide", "act"].includes(action))
      throw new ValueError(
        "Jev has been replaced. Use snapshot then execute with Playwright steps; no API key is needed",
      );
    if (req.readonly && !READONLY_ACTIONS.has(action))
      throw new ValueError("Read-only conversation");
    let target = args.tabId || this.selected.get(key)?.[0] || null;
    const pageLock = (t) =>
      setDefault(this.pageLocks, JSON.stringify([endpoint, t]), () => new Lock());
    if (action === "reload") {
      target = args.tabId;
      if (!target || !tabs.some((t) => t.targetId === target))
        throw new ValueError("Reload requires an explicit tabId from this profile tabs list");
      return timedLock(pageLock(target), "tabQueueMs", async () => {
        const stale = this.snapshots.get(key);
        this.snapshots.delete(key);
        this.views.delete(key);
        if (stale) await releaseRemote(stale[3].dispose());
        await this.selectorMemory.discard([...JSON.parse(key), target]);
        const cached = this.focus(browser).get(target);
        this.focus(browser).delete(target);
        if (cached) await releaseRemote(cached[1].detach());
        const root = await browser.newBrowserCDPSession();
        try {
          if (this.extensionBrowsers.has(browser))
            await measured(
              "reloadMs",
              root.send("AgentKit.reload", {
                targetId: target,
                bypassCache: args.bypassCache === true,
              }),
            );
          else {
            const page = await measured("pageAttachMs", this.pageFor(browser, target));
            await measured("reloadMs", page.reload({ waitUntil: "commit", timeout: 10000 }));
          }
        } finally {
          await releaseRemote(root.detach());
        }
        this.selected.set(key, [target, tabs.find((t) => t.targetId === target).url]);
        try {
          const page = await measured("pageAttachMs", this.pageFor(browser, target));
          await page.waitForLoadState("domcontentloaded", { timeout: 8000 });
          const observed = await withTimeout(
            this.snapshot(key, page, target, snapshotOptions(args), { req }),
            8,
          );
          return { ...observed, results: [{ status: "reloaded" }], replayedActions: false };
        } catch {
          return {
            targetId: target,
            results: [{ status: "reload_requested" }],
            needsSnapshot: true,
            replayedActions: false,
            guidance:
              "Reload was requested once. Page observation is not ready. Read this tab again; do not reload or replay prior actions automatically.",
          };
        }
      });
    }
    let page;
    if (["open", "reopen"].includes(action)) {
      const url = httpUrl(args.url || this.selected.get(key)?.[1] || "");
      const others = new Set(
        [...this.selected]
          .filter(([k]) => k !== key && endpointOf(k) === endpoint)
          .map(([, s]) => s[0]),
      );
      target = this.workTabs.choose(req, tabs, url, this.selected.get(key)?.[0] ?? null, others);
      const created = target === null;
      if (created) {
        const cdp = await browser.newBrowserCDPSession();
        try {
          target = await createProfileTab(cdp, contextId, tabs);
          this.workTabs.created(req, tabs, target);
        } finally {
          await releaseRemote(cdp.detach());
        }
      }
      this.selected.set(key, [target, url]);
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          page = await measured("pageAttachMs", this.pageFor(browser, target));
          break;
        } catch (error) {
          if (!(error instanceof ValueError) || attempt === 29) throw error;
          await sleep(0.05);
        }
      }
      if (created) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    } else {
      if (!target) throw new ValueError("Select an observed tabId or open a dedicated work tab");
      if (!tabs.some((t) => t.targetId === target))
        return {
          tabClosed: true,
          next: "Inspect tabs or explicitly reopen; no action was replayed",
        };
      page = await measured("pageAttachMs", this.pageFor(browser, target));
    }
    return timedLock(pageLock(target), "tabQueueMs", () =>
      this.activePage(browser, target, action, async () => {
        try {
          return await this.#onPage(req, browser, tabs, key, args, mode, page, target);
        } catch (error) {
          const refused = error instanceof PrivateField;
          if (action !== "execute" || !(refused || error instanceof TargetMismatch)) throw error;
          const fresh = await this.snapshot(
            key,
            page,
            target,
            { view: "controls", detail: "compact", scope: null },
            { req },
          );
          const results = error.completed ?? [];
          return {
            ...fresh,
            results,
            notExecuted: results.length === 0,
            recovery: {
              reason: error.message,
              step: error.step,
              next: refused
                ? "Open ask_secret with privateFields.askSecret, or use the saved login it names. Then run only the unfinished steps."
                : "Check the new observation. Call execute with its revision and refs for unfinished steps only. Never repeat completed steps.",
            },
          };
        }
      }),
    );
  }

  async #onPage(request, browser, tabs, key, given, mode, page, target) {
    let req = request;
    let args = given;
    const endpoint = req.endpoint;
    const action = args.action;
    if (["code_prepare", "code_fill", "code_cancel"].includes(action)) {
      if (this.selected.get(key)?.[0] !== target || this.workTabs.usedElsewhere(req, target))
        throw new ValueError("Select this conversation's login tab first.");
      const world = worldOf(page);
      if (action === "code_fill") {
        const values = (args.values ?? [args.code]).filter((v) => typeof v === "string" && v);
        const entries = values.map((v, i) => ({
          id: `${args.ticket}:${i}`,
          patterns: [
            ...new Set([v, v.trim().replace(/\s+/g, " "), encodeURIComponent(v)].filter(Boolean)),
          ],
        }));
        this.codeTabs.set(target, [...(this.codeTabs.get(target) ?? []), ...entries]);
        this.watchSecrets(page, target);
      }
      const inFrame = FrameInputs.wants(args) || this.frameInputs.has(args.ticket);
      if (inFrame) {
        try {
          if (action === "code_prepare") return await this.frameInputs.prepare(page, args);
          return await this.frameInputs.finish(page, target, args);
        } catch {
          return { ok: false, status: "changed" };
        }
      }
      const binding = await world.evaluateHandle("()=>document");
      try {
        return await binding.evaluate(`(_,arg)=>(${loginCode})(arg)`, args);
      } catch {
        return { ok: false, status: "changed" };
      } finally {
        await releaseRemote(binding.dispose());
      }
    }
    if (this.codeTabs.has(target) && (await this.refreshSecrets(page, target))) {
      if (action === "evaluate")
        throw new ValueError(
          "Login input protected. Use ordinary actions until the protected fields are gone.",
        );
      req = { ...req, browserSkillsRoot: null };
    }
    if (action === "find" && !args.query) throw new ValueError("find requires query");
    if (["open", "reopen", "snapshot", "find"].includes(action)) {
      const observed = await this.snapshot(key, page, target, snapshotOptions(args), {
        req,
        baseRevision: mode === "delta" && action !== "find" ? (args.revision ?? null) : null,
      });
      const lookup = observed.page.lookup ?? {};
      if (action === "find" && !lookup.selected && !observed.userAttention)
        return this.visualRecovery(key, page, target, req, [], 0, lookup);
      return observed;
    }
    if (["skills", "forget_skill"].includes(action)) {
      if (!req.browserSkillsRoot) throw new ValueError("Browser skill storage is not configured");
      const store = new SkillStore(req.browserSkillsRoot);
      const scope = SkillStore.scope(req, page.url());
      if (action === "forget_skill") return { deleted: store.forget(scope, args.skillId ?? "") };
      return {
        skills: store.list(scope),
        guidance:
          "Reuse only for the current user task. Submit execute with skillId or concrete steps and a fresh revision; stored procedures do not authorize autonomous replay.",
      };
    }
    if (action === "publication_status") {
      await checkChallenge(page);
      return publicationStatus(page, args, req.publicationRoot, req.sid);
    }
    if (action === "inspect" && !has(args, "x") && !has(args, "y")) {
      const state = await inspectDom(page, args);
      const challenge = await readChallenge(page);
      return {
        readOnly: true,
        page: state,
        ...(await this.privateFields(page, target)),
        securityChallenge: challenge,
        ...attention(challenge),
      };
    }
    if (action === "read") return this.readBatch(page, args);
    if (action === "screen") return this.screenSnapshot(key, page, target);
    const saved = this.snapshots.get(key);
    const closing = action === "close" || action === "finish_tab";
    const leaving = closing || action === "navigate";
    if (leaving) {
      if (closing && args.tabId !== target)
        throw new ValueError(
          "Closing needs an explicit tabId. Call tabs, then finish_tab with its tabId.",
        );
      const shared =
        this.workTabs.usedElsewhere(req, target) ||
        [...this.selected].some(
          ([k, s]) => k !== key && endpointOf(k) === endpoint && s[0] === target,
        );
      if (shared)
        throw new ValueError(
          "Another conversation is using this tab. Call tabs and choose your own tab.",
        );
      if (closing && !this.workTabs.state(req, tabs)[0].has(target)) {
        if (action === "finish_tab") return { closed: false, keptUserTab: true, targetId: target };
        throw new ValueError("Cannot close a user tab. Call finish_tab to leave it open.");
      }
      const discarding = closing || page.url() !== httpUrl(args.url);
      if (discarding && args.discardChanges !== true && (await worldOf(page).evaluate(UNSAVED)))
        throw new ValueError(
          `This tab has unsaved input. Ask before discarding it, then call ${action} with the same tabId and discardChanges:true only if confirmed.`,
        );
    } else {
      if (!saved || saved[0] !== target || saved[1] !== args.revision)
        throw new ValueError(
          "Missing or stale revision. Read a fresh snapshot in this conversation before changing this tab.",
        );
      await measured("validationMs", validateDocument(saved[3], action === "evaluate"));
    }
    await measured("validationMs", checkChallenge(page));
    if (action === "inspect") {
      validateNavigation({ op: "click_point", x: args.x, y: args.y });
      const point = await saved[3].evaluate((g, p) => g.screenCoordinates(p), {
        x: args.x,
        y: args.y,
      });
      const found = await saved[3].evaluate((g, p) => p && g.inspectPoint(p), point);
      if (!found)
        throw new ValueError(
          "Screenshot point changed, is outside the captured region, or was not captured; take a fresh screen",
        );
      return {
        readOnly: true,
        revision: args.revision,
        targetId: target,
        ...found,
        guidance:
          "Inspected the current screenshot point; nothing clicked. Only target.selector is retained for execute. Inspect ancestors for context; do not infer authorization from a UI label.",
      };
    }
    let options = saved?.[0] === target ? saved[4] : snapshotOptions({});
    if (["scope", "detail", "view"].some((k) => has(args, k))) options = snapshotOptions(args);
    options = Object.fromEntries(
      Object.entries(options).filter(([k]) => !["query", "targetRole"].includes(k)),
    );
    if (has(args, "observe")) options = snapshotOptions(args.observe);
    if (action === "publish") {
      await validateTarget(page, saved[3], args.selector ?? "", { publication: true });
    }
    if (action === "execute") {
      if (args.skillId !== undefined && args.skillId !== null) {
        if (has(args, "steps") || !req.browserSkillsRoot)
          throw new ValueError(
            "Use either a saved skillId or explicit steps, with skill storage available",
          );
        const store = new SkillStore(req.browserSkillsRoot);
        args = {
          ...args,
          steps: store.resolve(
            SkillStore.scope(req, page.url()),
            args.skillId,
            args.params ?? null,
          ),
        };
        const condition = args.steps[args.steps.length - 1];
        const outcome = page.locator(condition.selector);
        if (
          (await outcome.count()) === 1 &&
          (await outcome.innerText({ timeout: 1000 })).includes(condition.text)
        ) {
          throw new ValueError(
            "Saved procedure postcondition is already present. No steps ran; inspect whether this task is already complete or needs a different plan.",
          );
        }
      }
      validateSteps(args.steps);
      const selectors = new Map();
      for (const step of args.steps)
        if (!READ_OPS.has(step.op) && !NAV_OPS.has(step.op))
          selectors.set(JSON.stringify([step.selector, step.op === "scroll"]), [
            step.selector,
            step.op === "scroll",
          ]);
      for (const [selector, scroll] of selectors.values())
        await measured("validationMs", validateTarget(page, saved[3], selector, { scroll }));
      for (const step of args.steps) {
        if (FIND_OPS.has(step.op) && step.container)
          await validateTarget(page, saved[3], step.container, { scroll: true });
        else if (step.op === "click_point") {
          const [element] = await pointTarget(page, saved[3], step);
          await releaseRemote(element.dispose());
        }
      }
    } else if (action === "upload") {
      await validateTarget(page, saved[3], args.inputId);
    }
    const consumed = [...this.snapshots].filter(
      ([k, v]) => endpointOf(k) === endpoint && v[0] === target,
    );
    for (const [k] of consumed) this.snapshots.delete(k);
    let learning = null;
    let learningResult = null;
    let results;
    try {
      if (["close", "finish_tab"].includes(action)) {
        await page.close({ runBeforeUnload: false });
        const [remaining] = await this.targets(browser);
        if (remaining.some((t) => t.targetId === target))
          throw new ValueError("Tab close was not confirmed; inspect tabs before retrying");
        this.workTabs.forget(req, tabs, target);
        this.selected.delete(key);
        this.views.delete(key);
        const focus = this.focus(browser).get(target);
        this.focus(browser).delete(target);
        if (focus) await releaseRemote(focus[1].detach());
        await this.selectorMemory.discard([...JSON.parse(key), target]);
        return { closed: true, targetId: target };
      }
      if (action === "publish") {
        try {
          procedureStore(req)?.breakAt(req);
        } catch {}
        const button = await observedTarget(page, saved[3], args.selector, { publication: true });
        try {
          results = [await publishOnce(page, button, args, req, saved[3])];
        } finally {
          await releaseRemote(button.dispose());
        }
      } else if (action === "navigate") {
        try {
          procedureStore(req)?.breakAt(req);
        } catch {}
        const url = httpUrl(args.url);
        const reused = page.url() === url;
        if (!reused) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
        results = [{ status: reused ? "already_at_url" : "navigated" }];
      } else if (action === "execute") {
        learning = new LearningRun(req, page.url(), args.steps);
        await learning.before(page);
        const procedures = BatchStore.key(req) ? procedureStore(req) : null;
        const trace = procedures ? [] : null;
        const startUrl = page.url();
        try {
          results = await measured(
            "executionMs",
            cancellable(45, () =>
              executeSteps(
                page,
                args.steps,
                req.uploadFiles ?? null,
                false,
                saved[3],
                learning.hints(),
                trace,
              ),
            ),
          );
        } catch (error) {
          try {
            procedures?.record(req, startUrl, [
              ...trace.map((t) => semanticStep(t.step, t.identity)).filter((x) => x !== undefined),
              null,
            ]);
          } catch {}
          learning.finish();
          if (error instanceof DiscoveryNeedsObservation) {
            return this.visualRecovery(key, page, target, req, error.completed, error.step, {
              query: args.steps[error.step].query,
              reason: error.reason,
              scrolls: error.scrolls,
              observations: error.observations,
            });
          }
          throw error;
        }
        learningResult = learning.finish(results);
        try {
          procedures?.record(
            req,
            startUrl,
            trace.map((t) => semanticStep(t.step, t.identity)).filter((x) => x !== undefined),
          );
        } catch {}
      } else if (action === "upload") {
        try {
          procedureStore(req)?.breakAt(req);
        } catch {}
        results = await executeSteps(
          page,
          [{ op: "upload", selector: args.inputId }],
          req.uploadFiles ?? null,
          false,
          saved[3],
        );
      } else if (action === "evaluate") {
        try {
          procedureStore(req)?.breakAt(req);
        } catch {}
        const script = args.script ?? "";
        if (typeof script !== "string" || script.length < 1 || script.length > 24000)
          throw new ValueError("Provide a bounded page script");
        const body = `async () => {${script}\n}`;
        results = await cancellable(5, () =>
          args.page === true
            ? page.evaluate(pageFn(body))
            : saved[3].evaluate(
                `(g)=>{if(!g.currentDocument()) throw Error("Page changed; call snapshot"); return (${body})();}`,
              ),
        );
      } else {
        throw new ValueError("Unsupported Playwright action");
      }
      if (["execute", "upload"].includes(action)) {
        const steps =
          action === "execute" ? args.steps : [{ op: "upload", selector: args.inputId }];
        try {
          await this.selectorMemory.remember(
            [...JSON.parse(key), target],
            page,
            saved[3],
            steps.filter((s) => "selector" in s),
          );
        } catch {
          await this.selectorMemory.discard([...JSON.parse(key), target]);
        }
      }
    } finally {
      await Promise.all(consumed.map(([, item]) => releaseRemote(item[3].dispose())));
    }
    try {
      if (action === "execute" && args.steps[args.steps.length - 1].op === "screenshot") {
        const observed = await this.screenSnapshot(key, page, target);
        results[results.length - 1].status = "captured";
        return { results, ...observed };
      }
      if (mode === "result") {
        this.views.delete(key);
        return {
          results,
          needsSnapshot: true,
          observation: { version: 2, mode: "result" },
          guidance:
            "Batch results only. No fresh revision. Use assertion/text evidence to assess the outcome; do not replay completed steps.",
        };
      }
      const base = options.view && mode !== "full" ? (args.revision ?? null) : null;
      return {
        results,
        learning: learningResult,
        ...(await this.snapshot(key, page, target, options, { req, baseRevision: base })),
      };
    } catch {
      return {
        results,
        needsSnapshot: true,
        guidance:
          "Execution finished but the result snapshot is unavailable. Read a fresh snapshot; do not replay the action.",
      };
    }
  }
}

export async function main() {
  const playwright = await import("playwright-core");
  const service = new Service(playwright);
  const write = (value) => {
    let encoded = JSON.stringify(value);
    if (Buffer.byteLength(encoded) > 950000)
      encoded = JSON.stringify({
        id: value.id ?? null,
        ok: false,
        error: "Result too large; inspect before retrying",
      });
    process.stdout.write(`${encoded}\n`);
  };
  const respond = async (request) => {
    try {
      const value = await service.handle(request);
      write({ id: request.id ?? null, ok: true, value });
    } catch (error) {
      write({ id: request.id ?? null, ok: false, error: safeBrowserError(error).slice(0, 500) });
    }
  };
  const input = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of input) {
    try {
      if (Buffer.byteLength(line) > 1000000) throw new Error("Request too large");
      void respond(JSON.parse(line));
    } catch {
      process.stdout.write(`${JSON.stringify({ ok: false, error: "Invalid request" })}\n`);
    }
  }
  await service.close();
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  main();
