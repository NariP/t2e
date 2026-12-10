export type PlanStep = { id: string; title: string; after: string[]; sessionId: string | null };
export type Plan = { id: string; title: string; createdAt: string; steps: PlanStep[] };
export type GitLite = {
  repo: string;
  branch: string;
  mergeInto: string | null;
  pr: { number: number; state: string; base: string; draft?: boolean } | null;
  changed: number;
};
export type StepState = "done" | "running" | "waiting" | "failed" | "ready" | "blocked";

export function stepState(
  step: PlanStep,
  steps: PlanStep[],
  status: (sid: string) => string | undefined,
  git: (sid: string) => GitLite | null | undefined,
): StepState {
  if (step.sessionId) {
    const s = status(step.sessionId);
    const g = git(step.sessionId);
    if (g?.pr?.state === "MERGED" || s === "completed") return "done";
    if (s === "failed" || s === "stopped") return "failed";
    if (s === "waiting") return "waiting";
    return "running";
  }
  const done = (id: string) => {
    const p = steps.find((x) => x.id === id);
    return !!p && stepState(p, steps, status, git) === "done";
  };
  return step.after.every(done) ? "ready" : "blocked";
}
export function progress(states: StepState[]) {
  const done = states.filter((s) => s === "done").length;
  return {
    done,
    total: states.length,
    percent: states.length ? Math.round((done * 100) / states.length) : 0,
  };
}

export type BranchNode = {
  branch: string;
  repo: string;
  base: string | null;
  pr: GitLite["pr"];
  changed: number;
  depth: number;
  children: BranchNode[];
  warnings: string[];
};
export function branchTree(items: GitLite[]): BranchNode[] {
  const seen = new Map<string, GitLite>();
  for (const g of items) {
    if (g.branch && g.branch !== "(detached)") seen.set(`${g.repo}#${g.branch}`, g);
  }
  const nodes = new Map<string, BranchNode>();
  for (const [key, g] of seen)
    nodes.set(key, {
      branch: g.branch,
      repo: g.repo,
      base: g.pr?.base || g.mergeInto,
      pr: g.pr,
      changed: g.changed,
      depth: 0,
      children: [],
      warnings: [],
    });
  const roots = new Map<string, BranchNode>();
  for (const n of nodes.values()) {
    const parent = n.base ? nodes.get(`${n.repo}#${n.base}`) : undefined;
    if (parent) {
      parent.children.push(n);
      if (parent.pr?.state === "MERGED")
        n.warnings.push(`대상 브랜치 ${parent.branch}가 이미 머지됨 · 대상을 바꿔야 해요`);
    } else {
      const key = `${n.repo}#${n.base || "(대상 없음)"}`;
      let root = roots.get(key);
      if (!root) {
        root = {
          branch: n.base || "(대상 없음)",
          repo: n.repo,
          base: null,
          pr: null,
          changed: 0,
          depth: 0,
          children: [],
          warnings: [],
        };
        roots.set(key, root);
      }
      root.children.push(n);
    }
  }
  const walk = (n: BranchNode, d: number) => {
    n.depth = d;
    if (d >= 3) n.warnings.push(`${d}단으로 쌓인 브랜치`);
    n.children.sort((a, b) => a.branch.localeCompare(b.branch));
    for (const c of n.children) walk(c, d + 1);
  };
  const out = [...roots.values()];
  for (const r of out) walk(r, 0);
  return out;
}
