import { Server, Socket } from "node:net";
import { after } from "node:test";

function connectOptions(first, second) {
  if (typeof first === "object" && first !== null) return first;
  if (typeof first === "string" && !/^\d+$/.test(first)) return { path: first };
  return { port: Number(first), host: typeof second === "string" ? second : undefined };
}

const trusted = new Set();

export function trustLocalPort(port) {
  trusted.add(Number(port));
}

if (process.env.NODE_TEST_CONTEXT) {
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
    const loopback = ["127.0.0.1", "::1", "localhost"].includes(options.host);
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
  after(() => {
    if (unexpected.size) throw Error(`Unmocked test transport: ${[...unexpected].join(", ")}`);
  });
}
