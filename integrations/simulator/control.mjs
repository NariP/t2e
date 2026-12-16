import { randomBytes } from "node:crypto";
import { MobileController } from "../../vendor/agent-kit-mobile/packages/mobile-core/src/index.mjs";

export function createSimulator(drivers) {
  const kit = new MobileController({ drivers, leaseMs: 120000 });
  const grants = new Map();
  kit.start();
  async function input(actor, req) {
    if (
      ![
        "frame",
        "tap",
        "swipe",
        "text",
        "home",
        "back",
        ...(actor === "human" ? ["apps", "appearance", "touch", "key", "launch"] : []),
      ].includes(req.action)
    )
      throw new Error("Unknown simulator action");
    if (req.action === "tap" || req.action === "swipe") {
      const points = req.action === "tap" ? [req.x, req.y] : [req.x, req.y, req.toX, req.toY];
      if (!points.every((x) => Number.isFinite(x) && x >= 0 && x <= 1))
        throw new Error("Select a point on the simulator.");
    }
    const result = await kit.request(req.scope, req.id, actor, req);
    if (req.action !== "frame") return result;
    return {
      src: `data:${result.mime};base64,${Buffer.from(result.bytes).toString("base64")}`,
      geometry: result.geometry,
      frameId: result.frameId,
    };
  }
  function revoke(id) {
    for (const [key, grant] of grants) if (grant.id === id) grants.delete(key);
  }
  return {
    async human({ callId: _callId, ...req }) {
      if (req.action === "list") return kit.list();
      if (!req.scope || typeof req.scope !== "string") throw new Error("Choose an organization.");
      if (req.action === "sessions") return kit.status(req.scope);
      if (req.action === "connect") {
        const s = await kit.connect(req.scope, req.deviceId, req.platform);
        return s.owner ? s : kit.claim(req.scope, s.id, "human", s.epoch);
      }
      if (req.action === "disconnect") {
        await kit.disconnect(req.scope, req.id);
        revoke(req.id);
        return null;
      }
      if (req.action === "handoff" || req.action === "takeBack") {
        const owner = req.action === "handoff" ? "agent" : "human";
        const s = await kit.claim(req.scope, req.id, owner, req.epoch);
        revoke(req.id);
        if (owner === "human") return s;
        const key = randomBytes(32).toString("hex");
        grants.set(key, { id: req.id, scope: req.scope, epoch: s.epoch });
        return { ...s, key };
      }
      if (req.action === "heartbeat") return kit.heartbeat(req.scope, req.id, "human", req.epoch);
      return input("human", req);
    },
    async agent(key, req) {
      const grant = grants.get(key);
      if (!grant) throw new Error("Simulator handoff expired.");
      kit.heartbeat(grant.scope, grant.id, "agent", grant.epoch);
      if (req.action === "status") return kit.status(grant.scope).find((s) => s.id === grant.id);
      return input("agent", { ...req, ...grant });
    },
    async close() {
      grants.clear();
      await kit.dispose();
    },
  };
}
