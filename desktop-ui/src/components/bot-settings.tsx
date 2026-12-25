import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import type { BotMemoryTab } from "@/lib/bot-memory";
import { botColors, botTails } from "@/lib/bot-spirit";
import {
  type BotAskKind,
  type BotRow,
  type BotScope,
  type BotWatch,
  autonomyOptions,
  refreshBots,
  useBots,
} from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { useInbox } from "@/lib/inbox-store";
import { OrganizationName } from "@/lib/orgs";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { useAction } from "@/lib/use-action";
import { type Project, call } from "@/lib/workspace";
import { Pause, Play, Shuffle } from "lucide-react";
import { useState } from "react";
import { BotAvatar, type BotAvatarSpec, normalizeAvatar, pickAvatar } from "./bot-avatar";
import { BotMemoryFields, useBotMemory } from "./bot-memory-editor";
import { BotPermissionsFields, normalizeBotScope } from "./bot-permissions-fields";
import { BotTierField } from "./bot-tier-field";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input, Textarea } from "./ui/input";
import { Radio, RadioGroup } from "./ui/radio-group";
import { Pressable } from "./ui/rows";
import { StatusBadge } from "./ui/status-badge";
import "./bots.css";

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
  const [expanded, setExpanded] = useState(false);
  if (!notice) return null;
  const diffLines =
    notice.beforeSoul !== undefined && notice.afterSoul !== undefined
      ? computeSoulDiffLines(notice.beforeSoul, notice.afterSoul)
      : [];
  return (
    <section className="soul-change-banner" aria-label="봇 SOUL 자가 수정 알림">
      <div className="soul-change-head">
        <strong>봇이 SOUL을 수정했습니다</strong>
        <StatusBadge tone="info">
          v{notice.beforeRev} → v{notice.afterRev}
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
            변경 보기
          </Button>
          <Button type="button" size="xs" disabled={busy} onClick={() => onAcknowledge(notice)}>
            확인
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
  const lines = computeSoulDiffLines(proposal.before, proposal.after);
  return (
    <section className="soul-diff-card" aria-label="SOUL 변경 제안">
      <header className="soul-diff-head">
        <strong>SOUL 변경 제안</strong>
        <StatusBadge tone="review">검토 필요</StatusBadge>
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
          승인
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => onReject(proposal)}
        >
          거절
        </Button>
      </div>
    </section>
  );
}

type Draft = {
  name: string;
  responsibility: string;
  scope: BotScope;
  ask: BotAskKind[];
  avatar: BotAvatarSpec;
  watch: BotWatch;
  dailyReport: { enabled: boolean; time: string };
  autonomy: BotRow["autonomy"];
};
const draftOf = (bot: BotRow, own: Project[]): Draft => ({
  name: bot.name,
  responsibility: bot.responsibility,
  scope: normalizeBotScope(bot, own),
  ask: bot.ask ?? [],
  avatar: normalizeAvatar(bot.avatar, bot.id),
  watch: {
    sources: bot.watch?.sources ?? [],
    from: bot.watch?.from ?? "",
    subject: bot.watch?.subject ?? "",
    importantOnly: bot.watch?.importantOnly,
  },
  dailyReport: {
    enabled: bot.dailyReport?.enabled ?? true,
    time: bot.dailyReport?.time || "18:00",
  },
  autonomy: bot.autonomy || "suggest",
});
export function BotSettings({
  bot,
  projects,
  canExecute,
  minimal = false,
  soulProposal,
  soulChangeNotice,
  onApproveSoul,
  onRejectSoul,
  onAcknowledgeSoulChange,
}: {
  bot: BotRow;
  projects: Project[];
  canExecute: boolean;
  minimal?: boolean;
  soulProposal?: SoulDiffProposal | null;
  soulChangeNotice?: SoulChangeNotice | null;
  onApproveSoul?: (proposal: SoulDiffProposal) => void;
  onRejectSoul?: (proposal: SoulDiffProposal) => void;
  onAcknowledgeSoulChange?: (notice: SoulChangeNotice) => void;
}) {
  const t = useText();
  const own = projects.filter((p) => {
    const isInScope = !p.assistant && (!bot.org || p.org === bot.org);
    return isInScope;
  });
  const [draft, setDraft] = useState(() => draftOf(bot, own));
  const [memoryTab, setMemoryTab] = useState<BotMemoryTab>("soul");
  const memory = useBotMemory(bot.id, bot.revision);
  const [dismissedProposalId, setDismissedProposalId] = useState<string | null>(null);
  const [ackedNoticeIds, setAckedNoticeIds] = useState<string[]>(() =>
    readStoredJson<string[]>("t2e.soul-change-acked", []),
  );
  const { busy, error, run: execute, setError } = useAction("");
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const avatar = (patch: Partial<BotAvatarSpec>) =>
    setDraft((d) => ({ ...d, avatar: { ...d.avatar, ...patch } }));
  const others = useBots()
    .filter((b) => b.id !== bot.id && b.status !== "dismissed")
    .map((b) => normalizeAvatar(b.avatar, b.id));
  const shuffle = () => avatar(pickAvatar([...others, draft.avatar], String(Math.random())));
  const sources = useInbox("all").state.sources.filter(
    (x) => x.service !== "google-calendar" && x.org === bot.org,
  );
  const watch = (patch: Partial<BotWatch>) =>
    setDraft((d) => ({ ...d, watch: { ...d.watch, ...patch } }));
  const activeProposal =
    soulProposal ?? (bot as BotRow & { soulProposal?: SoulDiffProposal }).soulProposal ?? null;
  const visibleProposal =
    activeProposal && activeProposal.id !== dismissedProposalId ? activeProposal : null;
  const rawNotice =
    soulChangeNotice ??
    normalizeSoulChangeNotice(
      (bot as BotRow & { soulChangeNotice?: unknown; soul_change_notice?: unknown })
        .soulChangeNotice ?? (bot as BotRow & { soul_change_notice?: unknown }).soul_change_notice,
    );
  const visibleSoulNotice = rawNotice && !ackedNoticeIds.includes(rawNotice.id) ? rawNotice : null;

  async function run(operation: string, patch?: object) {
    if (!canExecute || busy) return;
    await execute(
      async () => {
        await call("bot_control", {
          projectId: "",
          operation,
          input: { id: bot.id, revision: bot.revision, patch },
        });
        refreshBots();
      },
      (e) => errorMessage(e, "봇 설정을 저장하지 못했어요."),
    );
  }
  const needsProject = !minimal && draft.scope.kind === "projects" && !draft.scope.ids.length;
  const canSave = canExecute && !busy && !needsProject && !memory.overLimit;
  function save() {
    if (needsProject) return;
    if (memory.overLimit) {
      setError("봇 기억 줄 분량은 8,000자 이하여야 해요.");
      return;
    }
    const patch = minimal
      ? { dailyReport: draft.dailyReport, autonomy: draft.autonomy }
      : {
          name: draft.name.trim(),
          responsibility: draft.responsibility.trim(),
          ...memory.patch,
          scope: draft.scope,
          ask: draft.ask,
          avatar: draft.avatar,
          watch: draft.watch,
          dailyReport: draft.dailyReport,
          autonomy: draft.autonomy,
        };
    void run("save", patch);
  }
  return (
    <form
      className="bot-settings"
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {!minimal && (
        <>
          <label>
            이름
            <Input
              required
              maxLength={80}
              value={draft.name}
              disabled={!canExecute}
              onChange={(e) => set("name", e.target.value)}
            />
          </label>
          <label>
            담당 업무
            <Textarea
              required
              maxLength={6000}
              value={draft.responsibility}
              disabled={!canExecute}
              onChange={(e) => set("responsibility", e.target.value)}
            />
          </label>
          <BotMemoryFields
            {...memory}
            tab={memoryTab}
            disabled={!canExecute}
            onTab={setMemoryTab}
            onDraft={memory.setDraft}
          >
            {visibleSoulNotice && (
              <SoulChangeNoticeBanner
                notice={visibleSoulNotice}
                busy={busy}
                onViewDiff={() => setMemoryTab("soul")}
                onAcknowledge={(notice) => {
                  const next = [...new Set([...ackedNoticeIds, notice.id])];
                  setAckedNoticeIds(next);
                  writeStoredJson("t2e.soul-change-acked", next);
                  onAcknowledgeSoulChange?.(notice);
                }}
              />
            )}
            {visibleProposal && (
              <SoulDiffCard
                proposal={visibleProposal}
                busy={busy}
                onApprove={(p) => {
                  memory.setDraft((d) => d && { ...d, soul: p.after });
                  setMemoryTab("soul");
                  setDismissedProposalId(p.id);
                  onApproveSoul?.(p);
                }}
                onReject={(p) => {
                  setDismissedProposalId(p.id);
                  onRejectSoul?.(p);
                }}
              />
            )}
          </BotMemoryFields>
          <BotPermissionsFields
            org={bot.org}
            projects={own}
            scope={draft.scope}
            ask={draft.ask}
            disabled={!canExecute || busy}
            onScope={(update) => setDraft((d) => ({ ...d, scope: update(d.scope) }))}
            onAsk={(update) => setDraft((d) => ({ ...d, ask: update(d.ask) }))}
          />
          <fieldset className="bot-watch">
            <legend>알림 맡기기</legend>
            <small>
              구독한 뒤 도착한 새 알림만 받아요. ‘알아서’는 답장 초안을, ‘제안’은 답장 방향을 대화에
              올려요. ‘조용히’는 알림만 표시해요. 전송 전에는 항상 확인받아요.
            </small>
            {sources.length ? (
              <div className="bot-project-picks">
                {sources.map((x) => (
                  <Checkbox
                    key={x.id}
                    checked={draft.watch.sources.includes(x.id)}
                    disabled={!canExecute}
                    onChange={(on) =>
                      watch({
                        sources: on
                          ? [...draft.watch.sources, x.id]
                          : draft.watch.sources.filter((id) => id !== x.id),
                      })
                    }
                  >
                    <span>{x.label || x.accountId}</span>
                    <small>
                      {x.service} · <OrganizationName id={x.org} />
                    </small>
                  </Checkbox>
                ))}
              </div>
            ) : (
              <small>알림함에 연결된 계정이 없어요. 알림함에서 먼저 연결해 주세요.</small>
            )}
            {draft.watch.sources.length > 0 && (
              <div className="bot-settings-row bot-watch-filters">
                <Checkbox
                  checked={!!draft.watch.importantOnly}
                  disabled={!canExecute}
                  onChange={(on) => watch({ importantOnly: on })}
                >
                  중요한 알림만 받기 (Slack은 답이 필요한 알림만)
                </Checkbox>
                <label>
                  보낸 사람
                  <Input
                    value={draft.watch.from ?? ""}
                    disabled={!canExecute}
                    placeholder="비우면 전부 · 쉼표로 여러 개"
                    onChange={(e) => watch({ from: e.target.value })}
                  />
                </label>
                <label>
                  제목에 포함
                  <Input
                    value={draft.watch.subject ?? ""}
                    disabled={!canExecute}
                    placeholder="비우면 전부 · 예: 문의, 환불"
                    onChange={(e) => watch({ subject: e.target.value })}
                  />
                </label>
              </div>
            )}
          </fieldset>
          <fieldset className="bot-character">
            <legend>캐릭터</legend>
            <BotAvatar spec={draft.avatar} mood="idle" size={88} label="캐릭터 미리보기" />
            <div className="bot-character-fields">
              <fieldset className="bot-tails" data-block="div" aria-label="꼬리">
                {botTails(t).map((tail) => (
                  <Pressable
                    type="button"
                    key={tail.id}
                    aria-pressed={draft.avatar.tail === tail.id}
                    aria-label={tail.label}
                    title={tail.label}
                    disabled={!canExecute}
                    onClick={() => avatar({ tail: tail.id })}
                  >
                    <BotAvatar spec={{ ...draft.avatar, tail: tail.id }} mood="idle" size={36} />
                  </Pressable>
                ))}
              </fieldset>
              <fieldset className="bot-colors" data-block="div" aria-label="색">
                {botColors(t).map((c) => (
                  <Pressable
                    type="button"
                    key={c.id}
                    aria-pressed={draft.avatar.color === c.id}
                    aria-label={c.label}
                    title={c.label}
                    disabled={!canExecute}
                    style={{ background: c.value }}
                    onClick={() => avatar({ color: c.id })}
                  />
                ))}
              </fieldset>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="bot-shuffle"
                disabled={!canExecute}
                onClick={shuffle}
              >
                <Shuffle aria-hidden />
                다른 봇과 겹치지 않게 고르기
              </Button>
            </div>
          </fieldset>
        </>
      )}
      <BotTierField bot={bot} disabled={!canExecute} />
      <fieldset>
        <legend>일일 보고</legend>
        <div className="bot-settings-row">
          <Checkbox
            className="bot-inline"
            checked={draft.dailyReport.enabled}
            disabled={!canExecute}
            onChange={(on) => set("dailyReport", { ...draft.dailyReport, enabled: on })}
          >
            오늘에 하루 정리 올리기
          </Checkbox>
          <Input
            type="time"
            size="sm"
            aria-label="보고 시각"
            value={draft.dailyReport.time}
            disabled={!canExecute || !draft.dailyReport.enabled}
            onChange={(e) => set("dailyReport", { ...draft.dailyReport, time: e.target.value })}
          />
        </div>
      </fieldset>
      <fieldset>
        <legend>능동성</legend>
        <RadioGroup
          className="bot-autonomy"
          label="능동성"
          value={draft.autonomy}
          disabled={!canExecute}
          onValueChange={(id) => set("autonomy", id as typeof draft.autonomy)}
        >
          {autonomyOptions(t).map((a) => (
            <Radio key={a.id} value={a.id}>
              <span>
                <strong>{a.label}</strong>
                <small>{a.hint}</small>
              </span>
            </Radio>
          ))}
        </RadioGroup>
      </fieldset>
      <ErrorLine>{error}</ErrorLine>
      <div className="bot-actions">
        <Button disabled={!canSave}>저장</Button>
        {["active", "paused"].includes(bot.status) && (
          <Button
            type="button"
            variant="outline"
            disabled={!canExecute || busy}
            onClick={() => void run(bot.status === "active" ? "pause" : "activate")}
          >
            {bot.status === "active" ? <Pause size={15} /> : <Play size={15} />}
            {bot.status === "active" ? "일시정지" : "다시 시작"}
          </Button>
        )}
      </div>
    </form>
  );
}
