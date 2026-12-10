import { visibleIn } from "./orgs.ts";
type TaggedProvider = { id: string; org: string; service: string };
export function preferredProviderId(rows: TaggedProvider[], org: string): string {
  const eligible = rows.filter((p) => visibleIn(p.org, org));
  const preferred = eligible.some((p) => p.org === org)
    ? eligible.filter((p) => p.org === org)
    : eligible;
  const first = preferred[0];
  return first && preferred.filter((p) => p.service === first.service).length === 1 ? first.id : "";
}
