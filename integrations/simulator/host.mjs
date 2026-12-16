import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { IOSDriver } from "../../vendor/agent-kit-mobile/packages/mobile-ios/src/index.mjs";
import { androidDriver } from "./android.mjs";
import { createSimulator } from "./control.mjs";

const resources = dirname(fileURLToPath(import.meta.url));
const sdk =
  process.env.ANDROID_HOME ??
  process.env.ANDROID_SDK_ROOT ??
  join(homedir(), "Library/Android/sdk");
const host = createSimulator({
  ios: new IOSDriver({
    touchBinary: join(resources, "touch"),
    captureBinary: join(resources, "capture"),
    chromeBinary: join(resources, "chrome"),
  }),
  android: androidDriver(join(sdk, "platform-tools", "adb")),
});
let root;
let socket;
const grants = new Map();
const server = createServer((client) => {
  client.setEncoding("utf8");
  client.setTimeout(15000, () => client.destroy());
  let raw = "";
  client.on("error", () => {});
  client.on("data", async (chunk) => {
    raw += chunk;
    if (raw.length > 65536) {
      client.destroy();
      return;
    }
    if (!raw.includes("\n")) return;
    client.pause();
    try {
      const { key, request } = JSON.parse(raw);
      client.end(`${JSON.stringify({ ok: await host.agent(key, request) })}\n`);
    } catch (e) {
      client.end(`${JSON.stringify({ error: e.message })}\n`);
    }
  });
});
async function openHandoff() {
  if (server.listening) return;
  root ??= await mkdtemp(join(tmpdir(), "t2e-sim-"));
  socket = join(root, "agent.sock");
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      server.removeListener("error", reject);
      done();
    });
  });
}
const lines = createInterface({ input: process.stdin });
try {
  for await (const line of lines) {
    let callId;
    try {
      if (line.length > 65536) throw new Error("Simulator request is too long");
      const req = JSON.parse(line);
      callId = req.callId;
      if (req.action === "handoff") await openHandoff();
      let output = await host.human(req);
      if (["handoff", "takeBack", "disconnect"].includes(req.action)) {
        const prev = grants.get(req.id);
        if (prev) {
          await rm(prev, { force: true });
          grants.delete(req.id);
        }
      }
      if (req.action === "handoff") {
        const { key, ...session } = output;
        const grant = join(root, `${randomUUID()}.json`);
        try {
          await chmod(socket, 0o600);
          await writeFile(grant, JSON.stringify({ socket, key }), { mode: 0o600, flag: "wx" });
        } catch (error) {
          await host.human({
            scope: req.scope,
            id: req.id,
            action: "takeBack",
            epoch: session.epoch,
          });
          throw error;
        }
        grants.set(req.id, grant);
        output = { ...session, grant, client: join(resources, "agent.mjs") };
      }
      process.stdout.write(`${JSON.stringify({ callId, ok: output })}\n`);
    } catch (e) {
      process.stdout.write(`${JSON.stringify({ callId, error: e.message })}\n`);
    }
  }
} finally {
  await host.close();
  if (server.listening) await new Promise((done) => server.close(done));
  if (root) await rm(root, { recursive: true, force: true });
}
