import { call } from "@/lib/workspace";
import { catalog, playback } from "./page-replies.ts";
import { pageRequest } from "./page-request.ts";

type Target = { addon: string; org: string; tab: string };

function page(target: Target, action: string, value?: number) {
  return call("addon_page_script", { request: { ...target, ...pageRequest(action, value) } });
}

export async function controlPage(target: Target, action: string, value?: number) {
  return playback.parse(await page(target, action, value));
}

export async function readPageCatalog(target: Target) {
  return catalog.parse(await page(target, "catalog"));
}
