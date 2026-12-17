import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";

export function installHostDouble() {
  if (window !== window.top) return;
  document.addEventListener("securitypolicyviolation", (event) => {
    void globalThis.recordUnexpected(`CSP.${event.effectiveDirective}`);
  });
  globalThis.__zod_globalConfig = { jitless: true };
  const calls = [];
  const callbacks = new Map();
  const listeners = new Map();
  let lastId = 0;
  globalThis.isTauri = true;
  globalThis.__T2E_TEST_CALLS__ = calls;
  async function unexpected(label) {
    const name = /^[a-zA-Z0-9_.:|-]{1,160}$/.test(label) ? label : "invalid-operation";
    await globalThis.recordUnmocked(name);
    throw new Error(`Unmocked host command: ${name}`);
  }
  const operations = (command, accepted) => (args) => {
    const op = args.request?.op ?? args.request?.kind ?? args.action?.kind;
    return Object.hasOwn(accepted, op) ? accepted[op] : unexpected(`${command}.${op}`);
  };
  const builtin = {
    release_status: null,
    read_app_data: ({ key }) => JSON.parse(localStorage.getItem(`data:${key}`)),
    save_app_data: ({ key, value }) =>
      localStorage.setItem(`data:${key}`, JSON.stringify(value ?? null)),
    change_events_active: false,
    model_catalog: [],
    get_usage: null,
    runner_profiles_status: null,
    engines_status: {
      nodeFound: true,
      claude: { installed: true, subscription: true },
      codex: { installed: true, subscription: false },
      gemini: { installed: false, subscription: false },
    },
    pet_status: { enabled: false, waiting: [], working: 0 },
    storage_notice: null,
    read_profile_section: ({ section }) => JSON.parse(localStorage.getItem(`profile:${section}`)),
    write_profile_section: ({ section, value }) =>
      localStorage.setItem(`profile:${section}`, JSON.stringify(value)),
    onboarding_connect: null,
    onboarding_candidates: [{ id: "Profile 1", name: "Work" }],
    chrome_pair_start: { code: "123456", expiresInSeconds: 300, packagePath: "/fixture/ext" },
    chrome_pair_status: "paired",
    chrome_pair_revoke: null,
    store_key: null,
    artifact_library: operations("artifact_library", { list: [] }),
    workspace_query: operations("workspace_query", {
      projects: [],
      bots: [],
      threads: [],
      pendingDecisions: [],
      importedProjects: [],
      rendererIndex: {
        revision: "1",
        rows: { projects: [], sessions: [], approvals: [], bots: [] },
      },
    }),
    inbox_action: operations("inbox_action", {
      summary: [],
      calendarAgenda: { events: [], unavailable: [] },
      list: [],
      rules: [],
      sources: [],
    }),
    today_overview: { projects: 0, waiting: 0, running: 0, cards: [] },
    browser_control: operations("browser_control", { hide: null }),
    routines_control: operations("routines_control", { list: [] }),
    jobs_control: (args) => {
      if (args.action.kind === "worker")
        return operations("jobs_control.worker", { locations: [] })(args.action);
      return operations("jobs_control", {
        status: { jobs: [], stallMinutes: 30 },
        conversations: [],
      })(args);
    },
    usage_balances: operations("usage_balances", { list: [] }),
    remote_control: operations("remote_control", {
      status: { devices: [], url: null, restoreOnLaunch: false },
      clientInbox: [],
    }),
    collector_status: { enabled: false, failed: 0, lastAttempt: null },
    archived_report: [],
    storage_report: { items: [], totals: {}, reclaimable: 0 },
    sleep_settings: {
      settings: { duringWork: true, window: null },
      manual: "off",
      active: "off",
      localJobs: 0,
      error: null,
    },
    system_status: {
      memoryBytes: null,
      memoryUsed: null,
      diskAvailable: null,
      diskTotal: null,
      batteryPercent: null,
    },
    "plugin:event|listen": ({ event, handler }) => {
      if (!callbacks.has(handler)) return unexpected("event.unknownCallback");
      listeners.set(handler, event);
      return handler;
    },
    "plugin:event|unlisten": ({ eventId }) => {
      listeners.delete(eventId);
      callbacks.delete(eventId);
    },
  };
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_event, id) {
      listeners.delete(id);
      callbacks.delete(id);
    },
  };
  globalThis.__TAURI_INTERNALS__ = {
    transformCallback(fn) {
      callbacks.set(++lastId, fn);
      return lastId;
    },
    async invoke(command, args = {}) {
      calls.push({ command, args: command === "store_key" ? { id: args.id } : args });
      const replies = { ...builtin, ...globalThis.__T2E_TEST_RESPONSES__ };
      if (!Object.hasOwn(replies, command)) return unexpected(command);
      const reply = replies[command];
      return typeof reply === "function" ? reply(args) : reply;
    },
  };
}

const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
export async function launchServer(dir, { injectHost = false } = {}) {
  const violations = [];
  const unmocked = [];
  const reports = new Map([
    [`/fixture-violation/${randomUUID()}`, violations],
    [`/fixture-unmocked/${randomUUID()}`, unmocked],
  ]);
  const [violationPath, unmockedPath] = [...reports.keys()];
  const record = `{
    const report = (path, label) => fetch(path,{method:"POST",mode:"same-origin",keepalive:true,headers:{"content-type":"text/plain"},body:label});
    globalThis.recordUnexpected = (label) => {
      document.documentElement.setAttribute("data-fixture-violation",label);
      return report(${JSON.stringify(violationPath)},label);
    };
    globalThis.recordUnmocked = (label) => report(${JSON.stringify(unmockedPath)},label);
  }`;
  const server = createServer(async (request, response) => {
    try {
      if (request.headers.host !== new URL(origin).host) {
        response.writeHead(403).end();
        return;
      }
      const path = new URL(request.url, origin).pathname;
      const report = reports.get(path);
      if (injectHost && report) {
        if (request.method !== "POST" || request.headers.origin !== origin) {
          response.writeHead(403).end();
          return;
        }
        let body = "";
        for await (const chunk of request) {
          if (body.length + chunk.length > 256) {
            response.writeHead(413).end();
            return;
          }
          body += chunk.toString();
        }
        if (!/^[a-zA-Z0-9_.:|-]{1,160}$/.test(body)) {
          response.writeHead(400).end();
          return;
        }
        if (!report.includes(body)) report.push(body);
        response.writeHead(204).end();
        return;
      }
      if (!["GET", "HEAD"].includes(request.method)) {
        response.writeHead(405).end();
        return;
      }
      if (injectHost && path === "/fixture-host.js") {
        response
          .writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" })
          .end(`${record}(${installHostDouble.toString()})();`);
        return;
      }
      const filename = resolve(dir, `.${path === "/" ? "/index.html" : path}`);
      if (!filename.startsWith(dir + sep)) throw new Error("Invalid asset");
      let body = await readFile(filename);
      if (injectHost && (path === "/" || path === "/index.html"))
        body = Buffer.from(
          body.toString().replace("<head>", '<head><script src="/fixture-host.js"></script>'),
        );
      response.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; form-action 'none'; object-src 'none'; base-uri 'none'",
      );
      response
        .writeHead(200, {
          "Content-Type": mime[extname(filename)] ?? "application/octet-stream",
          "Cache-Control": "no-store",
        })
        .end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done, reject) => server.once("error", reject).listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { server, origin, violations, unmocked };
}
