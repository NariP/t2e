import { TAGS, tagLabel } from "./orgs.ts";
export type BrowserLoginSpace = { id: string; label: string };
export type BrowserLoginState = { selected: string; spaces: BrowserLoginSpace[] };
export { TAGS as browserTags };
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
        label:
          space.id === org
            ? `${tagLabel(org)} · 기본 로그인`
            : space.label.endsWith(" · 공용")
              ? space.label
              : `${space.label} · ${org}`,
      })),
  );
}
