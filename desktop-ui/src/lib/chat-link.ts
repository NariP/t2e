import { SHARED, isTag } from "./orgs.ts";
export function chatWebUrl(href?: string): string | null {
  try {
    const url = new URL(href || "");
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export function chatLinkTarget(metaKey: boolean, remote: boolean) {
  return metaKey && !remote ? "in-app" : "external";
}

export function linkOrg(
  tag: string | undefined,
  projectOrg: string | undefined,
  botOrgs: string[],
): string {
  return [tag, projectOrg, ...botOrgs].find((o) => isTag(o)) || SHARED;
}
