import { call } from "@/lib/workspace";
import { pageRequest } from "./page-request.ts";

export async function controlPage<T>(
  target: { addon: string; org: string; tab: string },
  action: string,
  value?: number,
) {
  return call<T>("addon_page_script", {
    request: { ...target, ...pageRequest(action, value) },
  });
}
