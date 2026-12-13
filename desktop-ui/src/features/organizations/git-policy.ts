import { type Directory, saveAccount } from "./policy.ts";

export interface GitProfile {
  id: string;
  org: string;
  name: string;
  email: string;
  account?: string;
}
export interface GitBinding {
  org: string;
  repository: string | null;
  profile: string;
}
export interface GitSettings {
  profiles: GitProfile[];
  bindings: GitBinding[];
}

function validate(s: Directory, profile: GitProfile): GitProfile {
  const name = profile.name.trim();
  const email = profile.email.trim();
  if (
    !name ||
    !/^[^\s<>@]+@[^\s<>@]+$/.test(email) ||
    /[\r\n<>]/.test(name) ||
    name.includes(String.fromCharCode(0))
  )
    throw new Error("Enter a valid Git author name and email.");
  if (!s.organizations.some((o) => o.id === profile.org))
    throw new Error("Choose an organization.");
  if (
    profile.account &&
    !s.accounts.some(
      (a) =>
        !a.archived &&
        !a.needsReconnect &&
        a.id === profile.account &&
        a.scope.includes(profile.org) &&
        isGitService(a.service),
    )
  )
    throw new Error("Select an HTTPS account available to the organization.");
  return { ...profile, name, email };
}

export function addGitProfile(s: Directory, profile: GitProfile): Directory {
  const git = s.git ?? { profiles: [], bindings: [] };
  if (git.profiles.some((p) => p.id === profile.id)) throw new Error("Git profile already exists.");
  return { ...s, git: { ...git, profiles: [...git.profiles, validate(s, profile)] } };
}

export function bindGitProfile(
  s: Directory,
  org: string,
  repository: string | null,
  id: string,
): Directory {
  if (!s.git?.profiles.some((p) => p.org === org && p.id === id))
    throw new Error("This Git profile is unavailable to the selected organization.");
  return {
    ...s,
    git: {
      ...s.git,
      bindings: [
        ...s.git.bindings.filter((b) => b.org !== org || b.repository !== repository),
        { org, repository, profile: id },
      ],
    },
  };
}

export function routeGitProfile(s: Directory, org: string, repository: string | null) {
  const bindings = s.git?.bindings.filter((b) => b.org === org) ?? [];
  const binding =
    bindings.find((b) => b.repository === repository) ??
    bindings.find((b) => b.repository === null);
  return s.git?.profiles.find((p) => p.org === org && p.id === binding?.profile) ?? null;
}

export function isGitService(service: string) {
  try {
    const url = new URL(service);
    return url.protocol === "https:" && url.origin === service;
  } catch {
    return false;
  }
}

export function updateGitProfile(s: Directory, profile: GitProfile): Directory {
  if (!s.git?.profiles.some((p) => p.id === profile.id && p.org === profile.org))
    throw Error("Git profile not found.");
  const next = validate(s, profile);
  return {
    ...s,
    git: { ...s.git, profiles: s.git.profiles.map((p) => (p.id === profile.id ? next : p)) },
  };
}

export function removeGitProfile(s: Directory, org: string, id: string): Directory {
  if (!s.git?.profiles.some((p) => p.id === id && p.org === org))
    throw Error("Git profile not found.");
  return {
    ...s,
    git: {
      profiles: s.git.profiles.filter((p) => p.id !== id),
      bindings: s.git.bindings.filter((b) => b.profile !== id),
    },
  };
}

export function unbindGitProfile(s: Directory, org: string, repository: string | null): Directory {
  if (!s.git) return s;
  const bindings = s.git.bindings.filter((b) => b.org !== org || b.repository !== repository);
  if (bindings.length === s.git.bindings.length) return s;
  return { ...s, git: { ...s.git, bindings } };
}

export function addAuthor(s: Directory, profile: GitProfile) {
  const next = addGitProfile(s, profile);
  if (routeGitProfile(next, profile.org, null)) return next;
  return bindGitProfile(next, profile.org, null, profile.id);
}

export type GitHubIdentity = {
  accountId: string;
  host: string;
  service: string;
  handle: string;
  name: string;
  email: string;
};

export function connectGitHub(s: Directory, org: string, identity: GitHubIdentity): Directory {
  const { accountId, service, handle, name, email } = identity;
  if (!accountId || service !== `https://${identity.host}` || !isGitService(service))
    throw Error("Invalid GitHub account.");
  const existing = s.accounts.find(
    (a) =>
      a.owner === org &&
      a.kind === "oauth" &&
      a.service === service &&
      a.identity === handle &&
      !a.archived,
  );
  const account = existing?.id ?? accountId;
  const next = saveAccount(s, {
    ...existing,
    id: account,
    owner: org,
    scope: existing?.scope ?? [org],
    label: existing?.label ?? `GitHub ${handle}`,
    service,
    identity: handle,
    kind: "oauth",
    secretRef: accountId,
    needsReconnect: false,
  });
  const profile = next.git?.profiles.find((p) => p.org === org && p.account === account);
  if (!profile) return addAuthor(next, { id: accountId, org, name, email, account });
  if (routeGitProfile(next, org, null)) return next;
  return bindGitProfile(next, org, null, profile.id);
}
