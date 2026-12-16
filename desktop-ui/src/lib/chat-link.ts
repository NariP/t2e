import { ALL } from "./orgs.ts";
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
export function profilePrompt(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const { code, message } = error as { code?: string; message?: string };
  return code === "chrome_profile_required" && message ? message : null;
}

export function chatLinkTarget(metaKey: boolean, remote: boolean) {
  return metaKey && !remote ? "in-app" : "external";
}

export function linkOrg(
  tag: string | undefined,
  projectOrg: string | undefined,
  botOrgs: string[],
): string {
  if (tag && tag !== ALL) return tag;
  if (projectOrg && projectOrg !== ALL) return projectOrg;
  const unique = [...new Set(botOrgs.filter((id) => id && id !== ALL))];
  return unique.length === 1 ? (unique[0] ?? "") : "";
}
