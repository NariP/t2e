import { presentApproval } from "./approval-presentation.ts";
import { grant, classifyCodexRequest } from "./risk.ts";
import type { Ask, RunConfig } from "./types.ts";

export async function executionApproval(
  config: RunConfig,
  ask: Ask,
  method?: string,
  params?: unknown,
  title = "",
  summary = "",
): Promise<"accept" | "decline"> {
  if (config.readOnly || config.botChat) return "decline";
  if (config.permissionMode === "bypass") return "accept";
  const tool = method?.includes("fileChange") ? "fileChange" : "commandExecution";
  const preview = (reason?: string) => {
    const source = (params ?? {}) as Record<string, unknown>;
    const input: Record<string, unknown> = {};
    for (const key of [
      "command",
      "cwd",
      "paths",
      "changes",
      "grantRoot",
      "reason",
      "additionalPermissions",
    ]) {
      if (source[key] != null) input[key] = source[key];
    }
    if (tool === "fileChange" && !input.paths && source.changes)
      input.paths = Object.keys(source.changes);
    return presentApproval(tool, input, { reason, cwd: config.cwd, summary });
  };
  if (config.permissionMode === "guarded") {
    const risk = classifyCodexRequest(method || "", params || {}, config.cwd, {
      outward: true,
      allowed: config.allowActions,
      workDirs: config.workDirs,
    });
    if (risk.risk === "low") return "accept";
    const answer = await ask("permission", title, preview(risk.reason));
    if (answer.allow) grant(risk.ask);
    return answer.allow ? "accept" : "decline";
  }
  const answer = await ask("permission", title, preview());
  return answer.allow ? "accept" : "decline";
}
