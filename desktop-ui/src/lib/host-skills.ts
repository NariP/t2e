import { invoke } from "@tauri-apps/api/core";

type Row = { name: string; scope: string; folder: string; enabled: boolean; editable: boolean };
export async function skillCommand(command: string, args: Record<string, unknown>) {
  const target = { project: args.projectId || null, runner: args.provider };
  if (command === "list_skills") {
    const rows = await invoke<Row[]>("runner_skills", target);
    return rows.map((row) => ({
      ...row,
      path: row.folder,
      scope: row.scope === "Project" ? "project" : "global",
    }));
  }
  const scope = args.scope === "project" ? "Project" : "User";
  if (command === "create_skill")
    return invoke("runner_skill_change", {
      ...target,
      change: { op: "create", scope, folder: args.name, content: args.content },
    });
  const op =
    command === "read_skill"
      ? "read"
      : args.previousEnabled === args.enabled
        ? "save"
        : args.enabled
          ? "enable"
          : "disable";
  return invoke("runner_skill_change", {
    ...target,
    change: {
      op,
      scope,
      folder: args.path,
      revision: args.revision ?? "",
      content: args.content ?? "",
    },
  });
}
