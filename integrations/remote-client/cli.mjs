import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { call, pair } from "./client.mjs";
async function text() {
  const parts = [];
  let size = 0;
  for await (const part of process.stdin) {
    size += part.length;
    if (size > 32768) throw Error("Text exceeds 32 KiB.");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8").trim();
}
async function code() {
  if (!process.stdin.isTTY) return text();
  process.stderr.write("Pairing code from your Mac: ");
  const muted = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const prompt = createInterface({ input: process.stdin, output: muted, terminal: true });
  try {
    return (await prompt.question("")).trim();
  } finally {
    prompt.close();
    process.stderr.write("\n");
  }
}
export async function main(argv) {
  const args = [...argv];
  let config = join(homedir(), ".config", "t2e", "remote-client", "connection.json");
  if (args[0] === "--config") {
    args.shift();
    config = args.shift();
  }
  if (!config) throw Error("Provide a configuration path.");
  const [op, target, id] = args;
  if (op === "pair") {
    if (args.length !== 3) throw Error("Usage: pair HTTPS_TAILNET_ORIGIN DEVICE_NAME");
    await pair(config, target, await code(), id);
    return { paired: true };
  }
  if (op === "threads" || op === "status")
    return call(config, { kind: op === "threads" ? "threads" : "identity" });
  if (op === "read" && target) return call(config, { kind: "read", sessionId: target });
  if (op === "draft" && target)
    return call(config, { kind: "draft", sessionId: target, text: await text() });
  if (op === "request" && target && id)
    return call(config, {
      kind: "clientRequest",
      sessionId: target,
      requestId: id,
      text: await text(),
    });
  if (op === "result" && target) return call(config, { kind: "clientResult", requestId: target });
  throw Error(
    "Use pair ORIGIN NAME, status, threads, read THREAD, draft THREAD, request THREAD UUID, or result UUID.",
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2))
    .then((value) => process.stdout.write(`${JSON.stringify(value)}\n`))
    .catch((cause) => {
      process.stderr.write(`${String(cause.message)}\n`);
      process.exitCode = 1;
    });
