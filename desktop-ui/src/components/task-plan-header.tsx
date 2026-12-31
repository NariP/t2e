import type { Text } from "@/features/organizations/language";
import { useText } from "@/features/organizations/language";
import type { BotRow, BotTask } from "@/lib/bots";
import { planGroups, taskRows } from "@/lib/task-list";
import type { TaskRow } from "@/lib/task-list";
import type { Session } from "@/lib/workspace";
export function PlanHeader({
  row,
}: { row: Pick<TaskRow, "planTitle" | "planDone" | "planTotal"> }) {
  const t = useText();
  if (!row.planTitle) return null;
  return (
    <span className="bot-tasklist-section">
      <span>{t("Plan · {title}", "계획 · {title}", { title: row.planTitle })}</span>
      <span>
        {t("{done}/{total} done", "{done}/{total} 완료", {
          done: row.planDone ?? 0,
          total: row.planTotal ?? 0,
        })}
      </span>
    </span>
  );
}
export function branchHint(branch?: string | null) {
  if (!branch) return null;
  return {
    repo: "git",
    branch,
    worktree: null,
    changed: 0,
    upstream: null,
    mergeInto: null,
    base: null,
    ahead: null,
    behind: null,
    inProgress: null,
    conflicts: [],
    undo: null,
    pr: null,
  };
}

export function boardSections(
  bot: BotRow,
  sessions: Session[],
  t: Text,
  tasks: BotTask[],
  only?: string[],
) {
  const rows = new Map<string, TaskRow>();
  const pending = new Map<string, TaskRow[]>();
  if (!only && (bot.plans?.length || tasks.some(({ session }) => session.planId))) {
    const list = taskRows(bot, sessions, t);
    for (const row of [...list.open, ...list.failed, ...list.done]) {
      if (!row.planId) continue;
      if (row.sessionId) rows.set(row.sessionId, row);
      else pending.set(row.planId, [...(pending.get(row.planId) ?? []), row]);
    }
  }
  const groups = planGroups(tasks, (item) => rows.get(item.session.id)?.planId);
  const present = new Set(groups.map((group) => rows.get(group[0].session.id)?.planId));
  const waitingGroups = [...pending]
    .filter(([id]) => !present.has(id))
    .map(([, items]) => items)
    .filter((items): items is [TaskRow, ...TaskRow[]] => items.length > 0);
  return { groups, waitingGroups, rows, pending };
}
export function WaitingSteps({ rows, header }: { rows: TaskRow[]; header?: boolean }) {
  return (
    <>
      {header && rows[0] && (
        <li>
          <PlanHeader row={rows[0]} />
        </li>
      )}
      {rows.map((r) => (
        <li className="bot-board-line" key={r.id}>
          {r.title} · {r.stage}
        </li>
      ))}
    </>
  );
}
