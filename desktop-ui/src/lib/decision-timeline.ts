import type { Text } from "@/features/organizations/language";
import type { Approval, DecisionRecord } from "./workspace";

export type PendingDecision = { approval: Approval; sessionId: string };
export type DecisionEntry = {
  key: string;
  id: string;
  sessionId: string;
  after: number | null;
  approval?: Approval;
  record?: DecisionRecord;
};

const openStates = new Set(["pending", "expired"]);
const closedStates = new Set(["expired", "cancelled"]);

export function decisionTitle(record: DecisionRecord) {
  return record.prompt.split("\n")[0]?.trim() ?? "";
}

export function decisionDetails(record: DecisionRecord) {
  return record.prompt.split("\n").slice(1).join("\n").trim();
}

function answerSummary(answer: string) {
  let text = answer;
  try {
    const parsed: unknown = JSON.parse(answer);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      text = Object.values(parsed).map(String).join(", ");
  } catch {
    text = answer;
  }
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 79)}…` : flat;
}

function loginReceipt(t: Text, state: string) {
  if (state === "changed") return t("Input field changed", "입력칸이 바뀜");
  return t("✓ Entered", "✓ 입력됨");
}

export function isClosedDecision(record: DecisionRecord) {
  return closedStates.has(record.state) || record.answer === "expired";
}

export function outcomeText(record: DecisionRecord, t: Text) {
  if (isClosedDecision(record)) return t("Expired", "만료됨");
  if (record.state === "denied" || record.answer === "deny") return t("✕ Denied", "✕ 거절됨");
  switch (record.kind) {
    case "question":
      return t("Answer: {answer}", "답변: {answer}", { answer: answerSummary(record.answer) });
    case "loginCode":
      return loginReceipt(t, record.state);
    case "gitConnection":
      return t("✓ GitHub connected", "✓ GitHub 연결됨");
  }
  if (record.plan) return t("✓ Plan approved", "✓ 계획 승인");
  if (record.answer === "approve_run")
    return t("✓ Ran · allowed for this task", "✓ 실행됨 · 이 작업 동안 허용");
  return t("✓ Ran · allowed this once", "✓ 실행됨 · 이번만 허용");
}

export function answeredApproval(record: DecisionRecord): Approval {
  const isQuestion = record.kind === "question";
  return {
    id: record.id,
    kind: record.kind,
    title: isQuestion ? record.prompt : decisionTitle(record),
    details: isQuestion ? "" : decisionDetails(record),
    ...(record.presentation
      ? { presentation: record.presentation as Approval["presentation"] }
      : {}),
  };
}

function closedCard(record: DecisionRecord): Approval | undefined {
  if (record.kind !== "loginCode" || !record.code) return undefined;
  return {
    id: record.id,
    kind: record.kind,
    title: decisionTitle(record),
    details: "",
    code: record.code as Approval["code"],
  };
}

export function decisionEntries(
  records: DecisionRecord[] | undefined,
  pending: PendingDecision[],
): DecisionEntry[] {
  const open = new Map(pending.map((p) => [p.approval.id, p]));
  const seen = new Set<string>();
  const entries: DecisionEntry[] = [];
  for (const record of records ?? []) {
    seen.add(record.id);
    const approval = openStates.has(record.state)
      ? open.get(record.id)?.approval
      : closedCard(record);
    if (!approval && record.state === "pending") continue;
    entries.push({
      key: `decision:${record.id}`,
      id: record.id,
      sessionId: record.thread,
      after: record.after,
      approval,
      record,
    });
  }
  for (const p of pending)
    if (!seen.has(p.approval.id))
      entries.push({
        key: `decision:${p.approval.id}`,
        id: p.approval.id,
        sessionId: p.sessionId,
        after: null,
        approval: p.approval,
      });
  return entries;
}

function messagePosition(id: string | undefined) {
  if (id === undefined || !/^\d+$/u.test(id)) return undefined;
  return Number(id);
}

export function placeDecisions<Row extends { key: string }>(
  rows: Row[],
  messageId: (row: Row) => string | undefined,
  entries: DecisionEntry[],
  toRow: (entry: DecisionEntry) => Row,
): Row[] {
  if (!entries.length) return rows;
  const positions = rows.map((row) => messagePosition(messageId(row)));
  const slots = new Map<number, Row[]>();
  const tail: Row[] = [];
  for (const entry of entries) {
    if (entry.after === null) {
      tail.push(toRow(entry));
      continue;
    }
    let anchor = -1;
    positions.forEach((position, index) => {
      if (position !== undefined && position <= (entry.after ?? 0)) anchor = index;
    });
    if (anchor >= 0)
      while (anchor + 1 < rows.length && positions[anchor + 1] === undefined) {
        const next = rows[anchor + 1];
        if (next && messageId(next) !== undefined) break;
        anchor++;
      }
    slots.set(anchor, [...(slots.get(anchor) ?? []), toRow(entry)]);
  }
  const placed: Row[] = [...(slots.get(-1) ?? [])];
  rows.forEach((row, index) => {
    placed.push(row, ...(slots.get(index) ?? []));
  });
  return [...placed, ...tail];
}
