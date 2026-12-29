import { invoke } from "@tauri-apps/api/core";
import type { SavedRoutine } from "./capture-records";
import { botOwner, visibleOrganizations } from "./host-workspace";
import type { RoutineDefinition, ScheduleZoneChanges } from "./ipc.generated";
import { textError } from "./translation.ts";

interface Row {
  id: string;
  enabled: boolean;
  nextAt: number | null;
  last: { state: string; sessionId: string | null } | null;
  spec: RoutineDefinition & {
    agentSettled?: boolean;
    settledState?: string;
  };
}
const action = (organization: string, action: Record<string, unknown>) =>
  invoke<Row[]>("routines_control", { organization, action });
export function setScheduleTimeZone(organization: string, tz: string, correctMigration: boolean) {
  return invoke<ScheduleZoneChanges>("routines_control", {
    organization,
    action: { kind: "setTimezone", tz, correctMigration },
  });
}
function display(row: Row, owner: string) {
  const { spec } = row;
  const clock = spec.trigger.kind === "clock" ? spec.trigger : null;
  const interval = spec.trigger.kind === "interval" ? spec.trigger : null;
  const cron = spec.trigger.kind === "cron" ? spec.trigger : null;
  const at = row.nextAt ?? clock?.at ?? interval?.anchor;
  const scheduleKind: "clock" | "interval" | "cron" =
    spec.trigger.kind === "interval" || spec.trigger.kind === "cron" ? spec.trigger.kind : "clock";
  return {
    id: row.id,
    owner,
    name: spec.name,
    spaceId: spec.spaceId,
    provider: spec.options.runner,
    model: spec.options.model,
    effort: spec.options.effort,
    prompt: spec.prompt,
    enabled: row.enabled,
    location: "Mac",
    sessionId: spec.sessionId,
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
    lastStatus: row.last?.state ?? null,
    lastSession: row.last?.sessionId ?? null,
  };
}
export async function listRoutines() {
  return (
    await Promise.all(
      visibleOrganizations().map(async (org) =>
        (await action(org.id, { kind: "list" })).map((row) => display(row, org.id)),
      ),
    )
  ).flat();
}
export async function routineCommand(command: string, args: Record<string, unknown>) {
  if (command === "save_routine") {
    const item = args.item as SavedRoutine;
    const org =
      item.spaceId === "today" && item.id
        ? (await listRoutines()).find((row) => row.id === item.id)?.owner
        : botOwner(item.spaceId);
    if (!org)
      throw textError((t) =>
        t("The routine can't be found in this organization.", "이 조직에서 루틴을 찾을 수 없어요."),
      );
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
    if (item.id && !previous)
      throw textError((t) =>
        t("The routine can't be found in this organization.", "이 조직에서 루틴을 찾을 수 없어요."),
      );
    return action(org, {
      kind: "save",
      id: item.id || null,
      enabled: item.enabled,
      spec: {
        ...previous?.spec,
        name: item.name,
        spaceId: item.spaceId,
        prompt: item.prompt,
        options: {
          ...previous?.spec.options,
          runner: item.provider,
          model: item.model ?? "",
          effort: item.effort || null,
        },
        sessionId: item.sessionId ?? null,
        whenBusy: item.whenBusy ?? previous?.spec.whenBusy ?? "queue",
        precheck,
        trigger,
      },
    });
  }
  const item = (await listRoutines()).find(
    (r) =>
      r.id === args.id &&
      (!(args.spaceId ?? args.projectId) || r.spaceId === (args.spaceId ?? args.projectId)),
  );
  if (!item)
    throw textError((t) =>
      t("The routine can't be found in this organization.", "이 조직에서 루틴을 찾을 수 없어요."),
    );
  if (command === "chat_routine") return item;
  const org = item.owner;
  if (command === "remove_routine") return action(org, { kind: "remove", id: item.id });
  const rows = await action(org, {
    kind: "compareToggle",
    id: item.id,
    expected: args.expected,
    enabled: args.enabled,
  });
  const changed = rows.find((r) => r.id === item.id);
  if (!changed) throw textError((t) => t("Check the routine again.", "루틴을 다시 확인해 주세요."));
  return display(changed, org);
}
