import { useSyncExternalStore } from "react";
import { displayLanguage, watchDisplayLanguage } from "./error-text.ts";
import { type Text, textFor } from "./translation.ts";
export interface Org {
  id: string;
  name: string;
  label: string;
  personal: boolean;
}
export type OrgId = string;
export type OrganizationTag = string;
export const ALL = "all";
export const SHARED = "shared";
export const PERSONAL = "personal";
export let ORGS: Org[] = [];
export let TAGS: string[] = [];
export let SCOPES: string[] = [ALL];
export let currentOrg = ALL;
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};
export const subscribeOrganizations = (notify: () => void) => subscribe(notify);
export const useOrganizations = () => useSyncExternalStore(subscribe, () => ORGS);
export function setOrganizations(rows: { id: string; name: string }[], current?: string | null) {
  const next = current && rows.some((row) => row.id === current) ? current : ALL;
  if (
    next === currentOrg &&
    rows.length === ORGS.length &&
    rows.every((row, i) => row.id === ORGS[i]?.id && row.name === ORGS[i]?.name)
  )
    return;
  ORGS = rows.map(({ id, name }) => ({ id, name, label: name, personal: id === PERSONAL }));
  TAGS = ORGS.map((row) => row.id);
  SCOPES = [ALL, ...TAGS];
  currentOrg = next;
  for (const notify of listeners) notify();
}
setOrganizations([{ id: PERSONAL, name: "Personal" }]);
export const isShared = (id: string | undefined | null) => id === SHARED;
export const isTag = (id: string | undefined | null): id is OrganizationTag =>
  !!id && TAGS.includes(id);
export const isScope = (id: string | undefined | null) => id === ALL || isTag(id);
export const org = (id: string | undefined | null) => ORGS.find((row) => row.id === id);
export const tagLabel = (id: string) => org(id)?.label ?? id;
export const orgName = (id: string) => org(id)?.name ?? id;
export const visibleIn = (owner: string | undefined | null, view: string) =>
  view === ALL || owner === view;

export function organizationName(id: string, t: Text, rows: { id: string; name: string }[] = ORGS) {
  if (id === ALL) return t("All", "전체");
  if (id === SHARED) return t("Shared", "공유");
  const name = rows.find((row) => row.id === id)?.name?.trim();
  if (!name || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(name))
    return t("Unknown organization", "알 수 없는 조직");
  return name;
}
export function OrganizationName({ id }: { id: string }) {
  const language = useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
  return organizationName(id, textFor(language), useOrganizations());
}
