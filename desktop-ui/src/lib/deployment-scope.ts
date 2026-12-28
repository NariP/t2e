import deployment from "../../../src-tauri/declarations/deployment-services.json" with {
  type: "json",
};
import { optionalSync } from "./error-text.ts";
import type { Project, Session } from "./workspace";

type Row = { id: string; name: string; url: string };
type Link = {
  id: string;
  label: string;
  host: string;
  server?: string | null;
};
type Snapshot = { account: { id: string }; target: string; rows: Row[]; deploymentLinks?: Link[] };
export type DeploymentContext = { project?: Project; session?: Session };

function repository(link: Link) {
  const target: unknown = Reflect.get(link, deployment.ui.linkKey);
  if (target && typeof target === "object" && "repo" in target && typeof target.repo === "string")
    return target.repo;
  return undefined;
}

export function scopeDeployments<T extends Snapshot>(items: T[], context?: DeploymentContext): T[] {
  if (!context) return items;
  const { project, session } = context;
  const names = new Set(
    [project?.name, project?.path?.split("/").filter(Boolean).at(-1)].filter(
      (v): v is string => !!v,
    ),
  );
  const text = [
    session?.title,
    ...(session?.messages || []).filter((m) => !m.internal).map((m) => m.text),
  ].join("\n");
  const targets = new Map<string, Set<string>>();
  const commands: string[] = [];
  for (const a of session?.activities || []) {
    optionalSync(() => {
      const e = JSON.parse(a.detail);
      const input = e.input || e.args || e;
      if (typeof input.command === "string") commands.push(input.command);
      const result =
        e.event === "t2e-tool" ? (e.result?.ui?.deployments ?? e.result?.value) : undefined;
      const account = result?.account?.id || input.accountId;
      const target =
        result?.target ||
        result?.repo ||
        result?.project ||
        input.target ||
        input.repo ||
        input.project;
      if (typeof account === "string" && typeof target === "string" && target) {
        const set = targets.get(account) || new Set<string>();
        set.add(target);
        targets.set(account, set);
      }
    });
    if (a.text.startsWith("/") || a.text.startsWith("cd ")) commands.push(a.text);
  }
  const corpus = [text, ...commands].join("\n").toLowerCase();
  const mentioned = (value: string) => {
    if (!value) return false;
    if (names.has(value)) return true;
    if (value.length < 4) return false;
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9_-])${escaped}($|[^a-z0-9_-])`, "i").test(corpus);
  };
  return items.flatMap((item) => {
    const selected = targets.get(item.account.id);
    const matches = (id: string, name: string) =>
      !!selected?.has(id) || mentioned(id) || mentioned(name);
    const scoped = !!item.target && matches(item.target, item.target);
    const rows = scoped ? item.rows : item.rows.filter((r) => matches(r.id, r.name));
    const deploymentLinks = item.deploymentLinks?.filter(
      (l) => matches(repository(l) || l.server || l.id, l.label) || mentioned(l.host),
    );
    return rows.length || deploymentLinks?.length || scoped
      ? [{ ...item, rows, deploymentLinks }]
      : [];
  });
}
