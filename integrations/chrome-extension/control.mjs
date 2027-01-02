import { ControlTabs } from "./control-tabs.mjs";
import { Chunks, ExtensionRelay, packets } from "./kit.mjs";

export const CONTROL = 1;
const STOPPED = "Chrome stopped. Check completed changes before continuing.";

export function createControl(api) {
  const tabs = new ControlTabs(api);
  const relay = new ExtensionRelay({ api, tabs });
  const ready = tabs.restore();
  let cleanup = Promise.resolve();
  let connection = null;
  api.tabs.onRemoved.addListener((id) => void tabs.removed(id));

  async function letGo() {
    await Promise.allSettled([...relay.attaching.values()]);
    await relay.disposeAll();
    await Promise.allSettled(
      [...relay.attached].map(async (tabId) => {
        await api.debugger.detach({ tabId });
        relay.attached.delete(tabId);
      }),
    );
  }
  const actions = {
    status: async ({ sid }) => ({
      status: "connected",
      tabs: Object.values(tabs.leases).filter((lease) => lease.sid === sid).length,
    }),
    command: ({ sid, command }) => relay.command(sid, command),
    events: ({ sid }) => relay.poll(sid),
    dispose: async ({ sid }) => {
      await relay.dispose(sid);
      return {};
    },
    finish: async ({ sid }) => {
      const result = await tabs.finish(sid);
      await relay.finishSession(sid);
      return result;
    },
    closeGroup: async ({ sid }) => {
      const result = await tabs.closeGroup(sid);
      await relay.finishSession(sid);
      return result;
    },
  };
  async function run(owner, message) {
    const ensure = () => {
      if (connection !== owner) throw Error(STOPPED);
      if (!(Date.now() < message.deadlineMs))
        throw Error("The request timed out. Check completed changes before continuing.");
    };
    await ready;
    await cleanup;
    ensure();
    if (typeof message.sid !== "string" || !message.sid || !Object.hasOwn(actions, message.kind))
      throw Error("Unsupported browser request");
    if (message.title) await tabs.title(message.sid, message.title).catch(() => {});
    ensure();
    return actions[message.kind](message);
  }
  return {
    connect(port) {
      const owner = { port, chunks: new Chunks() };
      connection = owner;
      const send = (value) => {
        if (connection === owner) for (const packet of packets(value)) port.postMessage(packet);
      };
      return async (raw) => {
        if (connection !== owner || !["request", "chunk"].includes(raw?.type)) return;
        const message = owner.chunks.accept(raw);
        if (!message) return;
        const reply = { type: "result", id: message.id };
        try {
          reply.value = (await run(owner, message)) ?? null;
        } catch (error) {
          reply.error = String(error?.message || error).slice(0, 2000);
        }
        try {
          send(reply);
        } catch {
          if (connection === owner)
            port.postMessage({ type: "result", id: message.id, error: "Result too large" });
        }
      };
    },
    stop() {
      connection = null;
      cleanup = cleanup.then(letGo, letGo);
      return cleanup;
    },
    allow() {
      relay.revoked.clear();
    },
  };
}
