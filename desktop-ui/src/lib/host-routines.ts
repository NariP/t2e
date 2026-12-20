import { invoke } from "@tauri-apps/api/core";
import type { SavedRoutine } from "./capture-records";
import { botOwner, visibleOrganizations } from "./host-workspace";

interface Row {
  id: string;
  enabled: boolean;
  nextAt: number | null;
  last: { status: string; thread: string | null } | null;
  spec: {
    name: string;
    project: string;
    options: { runner: SavedRoutine["provider"]; model: string; effort: string | null };
    prompt: string;
    thread: string | null;
    afterRoutine?: string;
    afterStatus?: string;
    whenBusy?: "queue" | "skip" | "reject";
    agentSettled?: boolean;
    settledState?: string;
    precheck?: { command: string; timeoutSecs: number };
    trigger:
      | { kind: "clock"; at: number; repeat: string }
      | { kind: "interval"; minutes: number; anchor: number }
      | { kind: "cron"; expr: string; tz?: string }
      | { kind: "after"; parent: string; on: string };
  };
}
const action = (organization: string, action: Record<string, unknown>) =>
  invoke<Row[]>("routines_control", { organization, action });
function display(row: Row) {
  const { spec } = row;
  const clock = spec.trigger.kind === "clock" ? spec.trigger : null;
  const interval = spec.trigger.kind === "interval" ? spec.trigger : null;
  const cron = spec.trigger.kind === "cron" ? spec.trigger : null;
  const at = row.nextAt ?? clock?.at ?? interval?.anchor;
  const scheduleKind: "clock" | "interval" | "cron" =
    spec.trigger.kind === "interval" || spec.trigger.kind === "cron" ? spec.trigger.kind : "clock";
  return {
    id: row.id,
    name: spec.name,
    projectId: spec.project,
    provider: spec.options.runner,
    model: spec.options.model,
    effort: spec.options.effort,
    prompt: spec.prompt,
    enabled: row.enabled,
    location: "Mac",
    targetSessionId: spec.thread,
    targetSession: spec.thread,
    whenBusy: spec.whenBusy ?? "queue",
    agentSettled: spec.agentSettled,
    settledState: spec.settledState,
    nextRun: at ? new Date(at * 1000).toISOString() : "",
    repeat: clock?.repeat ?? "once",
    scheduleKind,
    intervalMinutes: interval?.minutes,
    cron: cron?.expr ?? "",
    precheckCommand: spec.precheck?.command ?? "",
    precheckTimeoutSecs: spec.precheck?.timeoutSecs ?? 15,
    afterRoutine: spec.trigger.kind === "after" ? spec.trigger.parent : null,
    afterStatus: spec.trigger.kind === "after" ? spec.trigger.on : null,
    lastStatus: row.last?.status ?? null,
    lastSession: row.last?.thread ?? null,
  };
}
export async function listRoutines() {
  return (
    await Promise.all(
      visibleOrganizations().map(async (org) =>
        (await action(org.id, { kind: "list" })).map(display),
      ),
    )
  ).flat();
}
export async function routineCommand(command: string, args: Record<string, unknown>) {
  if (command === "save_routine") {
    const item = args.item as SavedRoutine;
    const org = botOwner(item.projectId);
    const kind = String(item.scheduleKind || "clock");
    const anchor = Date.parse(item.nextRun);
    const anchorSec = Number.isFinite(anchor)
      ? Math.floor(anchor / 1000)
      : Math.floor(Date.now() / 1000);
    let trigger: Record<string, unknown>;
    if (item.afterRoutine) {
      trigger = { kind: "after", parent: item.afterRoutine, on: item.afterStatus ?? "success" };
    } else if (kind === "interval") {
      const minutes = Math.max(5, Number(item.intervalMinutes || 5));
      trigger = { kind: "interval", minutes, anchor: anchorSec };
    } else if (kind === "cron") {
      trigger = { kind: "cron", expr: String(item.cron || "").trim() };
    } else {
      trigger = { kind: "clock", at: anchorSec, repeat: item.repeat };
    }
    const precheckCommand = String(item.precheckCommand || "").trim();
    const precheck = precheckCommand
      ? {
          command: precheckCommand,
          timeoutSecs: Math.min(30, Math.max(1, Number(item.precheckTimeoutSecs || 15))),
        }
      : null;
    const previous = item.id
      ? (await action(org, { kind: "list" })).find((r) => r.id === item.id)
      : undefined;
    if (item.id && !previous) throw Error("이 조직에서 루틴을 찾을 수 없어요.");
    return action(org, {
      kind: "save",
      id: item.id || null,
      enabled: item.enabled,
      spec: {
        ...previous?.spec,
        name: item.name,
        project: item.projectId,
        prompt: item.prompt,
        options: {
          ...previous?.spec.options,
          runner: item.provider,
          model: item.model ?? "",
          effort: item.effort || null,
        },
        thread: item.targetSessionId ?? null,
        whenBusy: item.whenBusy ?? previous?.spec.whenBusy ?? "queue",
        precheck,
        trigger,
      },
    });
  }
  const item = (await listRoutines()).find(
    (r) => r.id === args.id && (!args.projectId || r.projectId === args.projectId),
  );
  if (!item) throw Error("이 조직에서 루틴을 찾을 수 없어요.");
  if (command === "chat_routine") return item;
  const org = botOwner(item.projectId);
  if (command === "remove_routine") return action(org, { kind: "remove", id: item.id });
  const rows = await action(org, {
    kind: "compareToggle",
    id: item.id,
    expected: args.expected,
    enabled: args.enabled,
  });
  const changed = rows.find((r) => r.id === item.id);
  if (!changed) throw Error("루틴을 다시 확인해 주세요.");
  return display(changed);
}
