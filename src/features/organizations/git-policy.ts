import type { Directory } from "./policy.ts";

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

export function addGitProfile(s: Directory, profile: GitProfile): Directory {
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
  const git = s.git ?? { profiles: [], bindings: [] };
  if (git.profiles.some((p) => p.id === profile.id)) throw new Error("Git profile already exists.");
  return { ...s, git: { ...git, profiles: [...git.profiles, { ...profile, name, email }] } };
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
