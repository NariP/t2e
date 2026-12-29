import { useText } from "@/features/organizations/language";
import { useState } from "react";
import { Button } from "./ui/button";
import { StatusBadge } from "./ui/status-badge";

export type SoulDiffProposal = {
  id: string;
  before: string;
  after: string;
  reason?: string;
};
export type SoulChangeNotice = {
  id: string;
  botId?: string;
  beforeRev: number;
  afterRev: number;
  diffSummary: string;
  updatedAt?: string;
  beforeSoul?: string;
  afterSoul?: string;
  acknowledged?: boolean;
};

export function normalizeSoulChangeNotice(raw: unknown): SoulChangeNotice | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.acknowledged === true) return null;
  const id = String(obj.id ?? "").trim();
  const beforeRev = Number(obj.beforeRev ?? obj.before_rev ?? 0);
  const afterRev = Number(obj.afterRev ?? obj.after_rev ?? 0);
  const diffSummary = String(obj.diffSummary ?? obj.diff_summary ?? "").trim();
  if (!id && !diffSummary) return null;
  return {
    id: id || `soul-${beforeRev}-${afterRev}`,
    botId:
      typeof (obj.botId ?? obj.bot_id) === "string" ? String(obj.botId ?? obj.bot_id) : undefined,
    beforeRev: Number.isFinite(beforeRev) ? beforeRev : 0,
    afterRev: Number.isFinite(afterRev) ? afterRev : 0,
    diffSummary,
    updatedAt:
      typeof (obj.updatedAt ?? obj.updated_at) === "string"
        ? String(obj.updatedAt ?? obj.updated_at)
        : undefined,
    beforeSoul:
      typeof (obj.beforeSoul ?? obj.before_soul) === "string"
        ? String(obj.beforeSoul ?? obj.before_soul)
        : undefined,
    afterSoul:
      typeof (obj.afterSoul ?? obj.after_soul) === "string"
        ? String(obj.afterSoul ?? obj.after_soul)
        : undefined,
  };
}

export function SoulChangeNoticeBanner({
  notice,
  busy = false,
  onViewDiff,
  onAcknowledge,
}: {
  notice: SoulChangeNotice | null;
  busy?: boolean;
  onViewDiff?: (notice: SoulChangeNotice) => void;
  onAcknowledge: (notice: SoulChangeNotice) => void;
}) {
  const t = useText();
  const [expanded, setExpanded] = useState(false);
  if (!notice) return null;
  const diffLines =
    notice.beforeSoul !== undefined && notice.afterSoul !== undefined
      ? computeSoulDiffLines(notice.beforeSoul, notice.afterSoul)
      : [];
  return (
    <section
      className="soul-change-banner"
      aria-label={t("Bot SOUL self-edit notice", "봇 SOUL 자가 수정 알림")}
    >
      <div className="soul-change-head">
        <strong>{t("The bot edited its SOUL", "봇이 SOUL을 수정했습니다")}</strong>
        <StatusBadge tone="info">
          {"v" as const}
          {notice.beforeRev} {"→ v" as const}
          {notice.afterRev}
        </StatusBadge>
        <div className="soul-change-actions">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => {
              if (onViewDiff) onViewDiff(notice);
              if (diffLines.length) setExpanded((v) => !v);
            }}
          >
            {t("View changes", "변경 보기")}
          </Button>
          <Button type="button" size="xs" disabled={busy} onClick={() => onAcknowledge(notice)}>
            {t("OK", "확인")}
          </Button>
        </div>
      </div>
      {notice.diffSummary && <p className="soul-change-summary">{notice.diffSummary}</p>}
      {expanded && diffLines.length > 0 && (
        <ul className="soul-diff-lines">
          {diffLines.map((line, index) => (
            <li key={`${line.kind}-${index}`} className={`soul-diff-line is-${line.kind}`}>
              <span>{DIFF_PREFIX[line.kind]}</span>
              <span>{line.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function computeSoulDiffLines(
  before: string,
  after: string,
): { kind: "same" | "remove" | "add"; text: string }[] {
  const prev = before.replace(/\r\n/g, "\n").split("\n");
  const next = after.replace(/\r\n/g, "\n").split("\n");
  const rows: { kind: "same" | "remove" | "add"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < prev.length || j < next.length) {
    const a = prev[i];
    const b = next[j];
    if (a !== undefined && a === b) {
      if (a !== "") rows.push({ kind: "same", text: a });
      i += 1;
      j += 1;
      continue;
    }
    if (a !== undefined && (b === undefined || !next.slice(j).includes(a))) {
      if (a !== "") rows.push({ kind: "remove", text: a });
      i += 1;
      continue;
    }
    if (b !== undefined) {
      if (b !== "") rows.push({ kind: "add", text: b });
      j += 1;
    }
  }
  return rows;
}

const DIFF_PREFIX: Record<"same" | "remove" | "add", string> = {
  same: " ",
  remove: "-",
  add: "+",
};

export function SoulDiffCard({
  proposal,
  busy = false,
  onApprove,
  onReject,
}: {
  proposal: SoulDiffProposal;
  busy?: boolean;
  onApprove: (proposal: SoulDiffProposal) => void;
  onReject: (proposal: SoulDiffProposal) => void;
}) {
  const t = useText();
  const lines = computeSoulDiffLines(proposal.before, proposal.after);
  return (
    <section className="soul-diff-card" aria-label={t("SOUL change proposal", "SOUL 변경 제안")}>
      <header className="soul-diff-head">
        <strong>{t("SOUL change proposal", "SOUL 변경 제안")}</strong>
        <StatusBadge tone="review">{t("Needs review", "검토 필요")}</StatusBadge>
      </header>
      {proposal.reason && <p className="soul-diff-reason">{proposal.reason}</p>}
      <ul className="soul-diff-lines">
        {lines.map((line, index) => (
          <li key={`${line.kind}-${index}`} className={`soul-diff-line is-${line.kind}`}>
            <span>{DIFF_PREFIX[line.kind]}</span>
            <span>{line.text}</span>
          </li>
        ))}
      </ul>
      <div className="soul-diff-actions">
        <Button type="button" size="sm" disabled={busy} onClick={() => onApprove(proposal)}>
          {t("Approve", "승인")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => onReject(proposal)}
        >
          {t("Deny", "거절")}
        </Button>
      </div>
    </section>
  );
}
