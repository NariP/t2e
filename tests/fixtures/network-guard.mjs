import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

function connectOptions(first, second) {
  if (typeof first === "object" && first !== null) return first;
  if (typeof first === "string" && !/^\d+$/.test(first)) return { path: first };
  return { port: Number(first), host: typeof second === "string" ? second : undefined };
}

const LOOPBACK = ["127.0.0.1", "::1", "localhost"];
const trusted = new Set();
let childEnv = {};
let attempts = () => [];

export function trustLocalPort(port) {
  trusted.add(Number(port));
}

export function childNetworkEnv() {
  return { ...childEnv };
}

export function outsideAttempts() {
  return attempts();
}

const isChild = process.env.T2E_NETWORK_GUARD === "child";

if (isChild) {
  const log = process.env.T2E_NETWORK_GUARD_LOG;
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const list = Array.isArray(args[0]) ? args[0] : args;
    const options = connectOptions(list[0], list[1]);
    if (options.path || LOOPBACK.includes(options.host ?? "localhost"))
      return connect.apply(this, args);
    const name = `${options.host}:${options.port}`;
    if (log) appendFileSync(log, `${process.pid} ${name}\n`);
    throw Error(`Unmocked test transport: ${name}`);
  };
} else if (process.env.NODE_TEST_CONTEXT) {
  const { after } = await import("node:test");
  const servers = new Set();
  const unexpected = new Set();
  const listen = Server.prototype.listen;
  const connect = Socket.prototype.connect;
  Server.prototype.listen = function (...args) {
    this.once("listening", () => servers.add(this));
    this.once("close", () => servers.delete(this));
    return listen.apply(this, args);
  };
  Socket.prototype.connect = function (...args) {
    const list = Array.isArray(args[0]) ? args[0] : args;
    const [first, second] = list;
    const callback = list.findLast((arg) => typeof arg === "function");
    const options = connectOptions(first, second);
    const loopback = LOOPBACK.includes(options.host);
    if (!options.path && loopback && trusted.has(Number(options.port)))
      return connect.apply(this, args);
    for (const server of servers) {
      const bound = server.address();
      if (typeof bound === "string" && options.path === bound) return connect.apply(this, args);
      if (
        !bound ||
        typeof bound !== "object" ||
        options.path ||
        Number(options.port) !== bound.port
      )
        continue;
      if (bound.address !== "127.0.0.1" && bound.address !== "::1") continue;
      if (options.host && options.host !== "localhost" && options.host !== bound.address) continue;
      const local = { ...options, host: bound.address };
      return callback ? connect.call(this, local, callback) : connect.call(this, local);
    }
    const name = options.path
      ? "unregistered local socket"
      : `${options.host ?? "localhost"}:${options.port}`;
    unexpected.add(name);
    throw Error(`Unmocked test transport: ${name}`);
  };

  const folder = mkdtempSync(join(tmpdir(), "t2e-network-guard-"));
  const log = join(folder, "attempts.log");
  appendFileSync(log, "");
  const sinkSeen = [];
  const sink = createServer((request, response) => {
    sinkSeen.push(`proxy ${request.method} ${request.url}`);
    response.writeHead(403).end();
  });
  sink.on("connect", (request, socket) => {
    sinkSeen.push(`proxy CONNECT ${request.url}`);
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await new Promise((ready, fail) => sink.once("error", fail).listen(0, "127.0.0.1", ready));
  sink.unref();
  const proxy = `http://127.0.0.1:${sink.address().port}`;
  const local = "127.0.0.1,localhost,::1";
  childEnv = {
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    ALL_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    all_proxy: proxy,
    NO_PROXY: local,
    no_proxy: local,
    NODE_OPTIONS: `--import=${import.meta.url}`,
    T2E_NETWORK_GUARD: "child",
    T2E_NETWORK_GUARD_LOG: log,
  };
  attempts = () => [
    ...sinkSeen,
    ...readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => `child ${line}`),
  ];
  after(() => {
    const seen = [...unexpected, ...attempts()];
    rmSync(folder, { recursive: true, force: true });
    if (seen.length) throw Error(`Unmocked test transport: ${seen.join(", ")}`);
  });
}
