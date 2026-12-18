import { ValueError } from "./runtime.mjs";

export async function createProfileTab(cdp, contextId, tabs) {
  const params = { url: "about:blank", background: true };
  if (contextId !== "default") params.browserContextId = contextId;
  const target = (await cdp.send("Target.createTarget", params)).targetId;
  const info = (await cdp.send("Target.getTargetInfo", { targetId: target })).targetInfo;
  if ((info.browserContextId ?? "default") !== contextId) {
    await cdp.send("Target.closeTarget", { targetId: target });
    throw new ValueError("Unexpected profile: blank tab closed without visiting the requested URL");
  }
  return target;
}
