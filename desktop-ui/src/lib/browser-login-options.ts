import type { Text } from "@/features/organizations/language";
import { TAGS, tagLabel } from "./orgs.ts";
export type BrowserLoginSpace = { id: string; label: string };
export type BrowserLoginState = { selected: string; spaces: BrowserLoginSpace[] };
export { TAGS as browserTags };
function loginLabel(t: Text, space: BrowserLoginSpace, org: string) {
  if (space.id === org)
    return t("{tag} · Default sign-in", "{tag} · 기본 로그인", { tag: tagLabel(org) });
  if (space.label.endsWith(" · 공용")) return space.label;
  return `${space.label} · ${org}`;
}

export function browserLoginOptions(
  groups: { org: string; spaces: BrowserLoginSpace[] }[],
  t: Text,
) {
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
        label: loginLabel(t, space, org),
      })),
  );
}
