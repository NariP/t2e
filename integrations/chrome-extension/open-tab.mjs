import identity from "./identity.mjs";
import { PROTOCOL, httpUrl } from "./protocol.mjs";
const creating = new Map();
async function groupTab(api, group, tab) {
  const key = `t2e-group-${tab.windowId}-${group.key}`;
  const sequence = (creating.get(key) || Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const previous = (await api.storage.session.get(key))[key];
      if (Number.isInteger(previous)) {
        try {
          const old = await api.tabGroups.get(previous);
          if (old.windowId === tab.windowId) {
            await api.tabs.group({ tabIds: tab.id, groupId: previous });
            return;
          }
        } catch {}
      }
      const id = await api.tabs.group({ tabIds: tab.id });
      await api.tabGroups.update(id, { title: group.title });
      await api.storage.session.set({ [key]: id });
    });
  creating.set(key, sequence);
  try {
    await sequence;
  } finally {
    if (creating.get(key) === sequence) creating.delete(key);
  }
}
export async function openRequestedTab(api, token, event) {
  if (event?.type !== "openUrl" || !/^[a-f\d]{32}$/.test(event.request)) return;
  let opened = false;
  let reason = null;
  try {
    const state = await api.storage.local.get(["token", "paused"]);
    if (state.token === token && !state.paused) {
      const url = httpUrl(event.url).href;
      const group = event.group;
      if (
        group &&
        (!/^[a-f0-9]{64}$/i.test(group.key) ||
          typeof group.title !== "string" ||
          !group.title.trim() ||
          [...group.title].length > 64)
      )
        throw Error("Invalid conversation group.");
      if (group && !(await api.permissions.contains({ permissions: ["tabGroups"] }))) {
        reason = "tab_groups_permission_required";
        throw Error("Enable conversation tab groups in the extension.");
      }
      const tab = await api.tabs.create({ url, active: true });
      if (group) {
        try {
          await groupTab(api, group, tab);
          await api.storage.session.set({
            [`t2e-review-${tab.id}`]: { grant: event.request, origin: new URL(url).origin },
          });
        } catch (e) {
          if (Number.isInteger(tab?.id)) await api.tabs.remove(tab.id);
          throw e;
        }
      }
      opened = Number.isInteger(tab?.id);
    }
  } catch {
    opened = false;
  }
  await api.runtime.sendNativeMessage(identity.host, {
    action: "ackOpen",
    protocol: PROTOCOL,
    token,
    request: event.request,
    opened,
    ...(reason ? { reason } : {}),
  });
}
