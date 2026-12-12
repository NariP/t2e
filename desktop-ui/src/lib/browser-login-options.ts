import { TAGS, tagLabel } from "./orgs.ts";
export type BrowserLoginSpace = { id: string; label: string };
export type BrowserLoginState = { selected: string; spaces: BrowserLoginSpace[] };
export { TAGS as browserTags };
function loginLabel(space: BrowserLoginSpace, org: string) {
  if (space.id === org) return `${tagLabel(org)} · 기본 로그인`;
  if (space.label.endsWith(" · 공용")) return space.label;
  return `${space.label} · ${org}`;
}

export function browserLoginOptions(groups: { org: string; spaces: BrowserLoginSpace[] }[]) {
  const seen = new Set<string>();
  return groups.flatMap(({ org, spaces }) =>
    spaces
      .filter((space) => {
        if (seen.has(space.id)) return false;
        seen.add(space.id);
        return true;
      })
      .map((space) => ({
        value: space.id,
        org,
        label: loginLabel(space, org),
      })),
  );
}
