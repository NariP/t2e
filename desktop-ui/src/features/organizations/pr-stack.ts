export type Pull = {
  number: number;
  title: string;
  state: string;
  merged: boolean;
  head: string;
  headSha: string;
  base: string;
  baseSha: string;
};
export function repositoryFromOrigin(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.origin !== "https://github.com" || u.username || u.password || u.search || u.hash)
      return null;
    const repo = u.pathname.slice(1).replace(/\.git$/, "");
    return /^[\w-]+\/[\w.-]+$/.test(repo) && repo.split("/").every((v) => v !== "." && v !== "..")
      ? repo
      : null;
  } catch {
    return null;
  }
}
export function planStack(rows: Pull[], branch: string): Pull[] {
  const current = rows.find((r) => r.state === "open" && r.head === branch);
  if (!current) return [];
  const seen = new Set([current.number]);
  const lineage = [current];
  let parent = current;
  while (true) {
    const next = rows.find((r) => r.head === parent.base && (r.merged || r.state === "open"));
    if (!next) break;
    if (seen.has(next.number)) throw Error("Pull request stack contains a cycle.");
    seen.add(next.number);
    lineage.unshift(next);
    parent = next;
  }
  const addChildren = (head: string) => {
    for (const next of rows.filter((r) => r.state === "open" && r.base === head)) {
      if (seen.has(next.number)) throw Error("Pull request stack contains a cycle.");
      seen.add(next.number);
      lineage.push(next);
      addChildren(next.head);
    }
  };
  addChildren(current.head);
  return lineage;
}

export function pullConnector(repo: string): import("../artifacts/author.ts").Bundle {
  if (repositoryFromOrigin(`https://github.com/${repo}`) !== repo)
    throw Error("Invalid GitHub repository");
  const path = `/repos/${repo}/pulls`;
  return {
    manifest: {
      schemaVersion: 1,
      version: "1.0.0",
      packageId: "github-pull-requests",
      kind: "connector",
      name: `GitHub · ${repo}`,
      provider: "githubPulls",
      baseUrl: "https://api.github.com",
      requiresAuth: true,
      actions: [
        { id: "pulls", title: "Read pull requests", operation: "read", path },
        { id: "change-base", title: "Update pull request base", operation: "update", path },
      ],
    },
    files: {},
  };
}
