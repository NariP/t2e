import { invoke } from "@tauri-apps/api/core";

import type { RunnerSkill, SkillDocument } from "./ipc.generated";

export async function listSkills(target: Record<string, unknown>) {
  const rows = await invoke<RunnerSkill[]>("runner_skills", target);
  return rows.map((row) => ({
    ...row,
    path: row.folder,
    scope: row.scope === "Project" ? "project" : "global",
  }));
}

export function readSkill(args: Record<string, unknown>) {
  return invoke<SkillDocument>("runner_skill_change", {
    project: args.projectId || null,
    runner: args.provider,
    change: {
      op: "read",
      scope: args.scope === "project" ? "Project" : "User",
      folder: args.path,
      revision: args.revision ?? "",
      content: args.content ?? "",
    },
  });
}
function skillOperation(args: Record<string, unknown>) {
  if (args.previousEnabled === args.enabled) return "save";
  return args.enabled ? "enable" : "disable";
}

export async function skillCommand(command: string, args: Record<string, unknown>) {
  const target = { project: args.projectId || null, runner: args.provider };
  if (command === "list_skills") return listSkills(target);
  if (command === "read_skill") return readSkill(args);
  const scope = args.scope === "project" ? "Project" : "User";
  if (command === "create_skill")
    return invoke("runner_skill_change", {
      ...target,
      change: { op: "create", scope, folder: args.name, content: args.content },
    });
  const op = skillOperation(args);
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
