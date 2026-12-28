import { selectedPage } from "./page-actions.mjs";
import lists from "./recognition.mjs";

const labels = Object.fromEntries(
  Object.entries(lists).map(([key, { ko, en }]) => [key, [...ko, ...en]]),
);

async function active(api) {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (!Number.isSafeInteger(tab?.id) || !tab?.url?.startsWith("https://"))
    throw Error("Open an HTTPS tab first.");
  return tab;
}
async function run(api, tab, action) {
  const values = await api.scripting.executeScript({
    target: { tabId: tab.id, frameIds: [0] },
    world: "ISOLATED",
    func: selectedPage,
    args: [{ ...action, url: tab.url }, labels],
  });
  const result = values[0]?.result;
  if (!result?.ok) throw Error("Review this tab again.");
  return result;
}
export async function inspectTab(api, authorized = async () => true) {
  if (!(await api.permissions.request({ permissions: ["scripting"] })))
    throw Error("Allow page actions for this selected tab.");
  if (!(await authorized())) throw Error("Resume this paired profile.");
  const tab = await active(api);
  return { id: tab.id, url: tab.url, page: await run(api, tab, { kind: "inspect" }) };
}
export async function applyTab(api, review, action) {
  const tab = await active(api);
  if (tab.id !== review?.id || tab.url !== review.url)
    throw Error("The selected tab changed. Review it again.");
  if (action.kind === "navigate") {
    if (
      !review.page.links.some((link) => link.url === action.url) ||
      new URL(action.url).origin !== new URL(tab.url).origin
    )
      throw Error("Select a reviewed same-site link.");
    return api.tabs.update(tab.id, { url: action.url });
  }
  if (!["scroll", "search", "button", "chooseFile", "publish"].includes(action.kind))
    throw Error("Select an available action.");
  return run(api, tab, { ...action, started: review.page.started });
}
