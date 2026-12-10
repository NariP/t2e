import {
  type Directory,
  addOrganization,
  personalId,
  saveAccount,
} from "../organizations/policy.ts";

export type OrgProposal = { id: string; name: string };
export type LegacyAccount = {
  id: string;
  sourceOrg: string;
  label: string;
  service: string;
  kind: "api-key" | "password" | "oauth";
  archived: boolean;
};
export type Scope = { owner: string; scope: string[] };

export function initialAccountScope(source: LegacyAccount, mapped: Record<string, string>): Scope {
  if (source.sourceOrg === "shared")
    return {
      owner: personalId,
      scope: [...new Set([personalId, ...Object.values(mapped).filter(Boolean)])],
    };
  const owner = mapped[source.sourceOrg] ?? "";
  return { owner, scope: owner ? [owner] : [] };
}

export function acceptDirectory(
  before: Directory,
  proposed: OrgProposal[],
  mapped: Record<string, string>,
  accounts: (LegacyAccount & Scope)[],
) {
  let next = before;
  const selected = new Set(Object.values(mapped));
  for (const { id, name } of proposed) {
    if (selected.has(id) && !next.organizations.some((o) => o.id === id))
      next = addOrganization(next, id, name);
  }
  for (const source of accounts) {
    if (next.accounts.some((row) => row.id === source.id)) continue;
    const { sourceOrg: _, ...metadata } = source;
    const account = { ...metadata, needsReconnect: true };
    next = saveAccount(next, account);
  }
  return next;
}
