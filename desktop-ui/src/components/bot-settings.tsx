import { attempt } from "@/lib/attempt";
import {
  AUTONOMY,
  type BotRow,
  type BotScope,
  type BotWatch,
  refreshBots,
  useBots,
} from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { useInbox } from "@/lib/inbox-store";
import { TAGS } from "@/lib/orgs";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { type Project, call } from "@/lib/workspace";
import { Pause, Play, Shuffle } from "lucide-react";
import { useState } from "react";
import {
  BOT_COLORS,
  BOT_TAILS,
  BotAvatar,
  type BotAvatarSpec,
  normalizeAvatar,
  pickAvatar,
} from "./bot-avatar";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input, Textarea } from "./ui/input";
import { Radio, RadioGroup } from "./ui/radio-group";
import { Pressable } from "./ui/rows";
import { Select } from "./ui/select";
import { StatusBadge } from "./ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import "./bots.css";

export type BotMemorySlot = "soul" | "facts" | "doNot" | "openThreads";
export type BotMemorySections = Record<BotMemorySlot, string>;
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

const SECTION_META: {
  key: BotMemorySlot;
  heading: string;
  label: string;
  hint: string;
}[] = [
  {
    key: "soul",
    heading: "SOUL",
    label: "SOUL",
    hint: "봇의 말투, 판단 기준, 일하는 성격을 적어요.",
  },
  {
    key: "facts",
    heading: "Curated Facts",
    label: "Curated Facts",
    hint: "봇이 오래 기억해야 할 프로젝트·업무 사실이에요.",
  },
  {
    key: "doNot",
    heading: "Do-Not Rules",
    label: "Do-Not Rules",
    hint: "절대 하지 말아야 할 행동과 경계 규칙을 적어요.",
  },
  {
    key: "openThreads",
    heading: "Open Threads",
    label: "Open Threads",
    hint: "후속 확인이 남아 있는 미결 과제를 적어요.",
  },
];

const HEADING_TO_SLOT: Record<string, BotMemorySlot> = {
  soul: "soul",
  "curated facts": "facts",
  facts: "facts",
  "do-not rules": "doNot",
  "do-not": "doNot",
  donot: "doNot",
  "open threads": "openThreads",
};

export const emptyBotMemory = (): BotMemorySections => ({
  soul: "",
  facts: "",
  doNot: "",
  openThreads: "",
});

export function parseBotMemory(raw: string): BotMemorySections {
  const sections = emptyBotMemory();
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (!normalized) return sections;

  const lines = normalized.split("\n");
  let current: BotMemorySlot | null = null;
  let foundSection = false;
  const buffers: Record<BotMemorySlot, string[]> = {
    soul: [],
    facts: [],
    doNot: [],
    openThreads: [],
  };

  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    const heading = match?.[1];
    const slot = heading ? HEADING_TO_SLOT[heading.toLowerCase()] : undefined;
    if (slot) {
      foundSection = true;
      current = slot;
      continue;
    }
    if (current) {
      buffers[current].push(line);
    }
  }

  if (!foundSection) {
    sections.facts = normalized;
    return sections;
  }

  for (const { key } of SECTION_META) {
    sections[key] = buffers[key].join("\n").trim();
  }
  return sections;
}

export function serializeBotMemory(sections: BotMemorySections): string {
  const cleaned: BotMemorySections = {
    soul: sections.soul.trim(),
    facts: sections.facts.trim(),
    doNot: sections.doNot.trim(),
    openThreads: sections.openThreads.trim(),
  };
  if (!cleaned.soul && !cleaned.doNot && !cleaned.openThreads) {
    return cleaned.facts;
  }
  return SECTION_META.filter(({ key }) => cleaned[key].length > 0)
    .map(({ key, heading }) => `## ${heading}\n${cleaned[key]}`)
    .join("\n\n");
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
  memorySections: BotMemorySections;
  provider: BotRow["provider"];
  scope: BotScope;
  avatar: BotAvatarSpec;
  watch: BotWatch;
  dailyReport: { enabled: boolean; time: string };
  autonomy: BotRow["autonomy"];
};
const draftOf = (bot: BotRow): Draft => ({
  name: bot.name,
  responsibility: bot.responsibility,
  memorySections: parseBotMemory(bot.memory),
  provider: bot.provider,
  scope: bot.scope ?? { kind: "projects", ids: [bot.projectId] },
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
  onDone,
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
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(bot));
  const [memoryTab, setMemoryTab] = useState<BotMemorySlot>("soul");
  const [dismissedProposalId, setDismissedProposalId] = useState<string | null>(null);
  const [ackedNoticeIds, setAckedNoticeIds] = useState<string[]>(() =>
    readStoredJson<string[]>("t2e.soul-change-acked", []),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const setMemorySlot = (slot: BotMemorySlot, value: string) =>
    setDraft((d) => ({ ...d, memorySections: { ...d.memorySections, [slot]: value } }));
  const avatar = (patch: Partial<BotAvatarSpec>) =>
    setDraft((d) => ({ ...d, avatar: { ...d.avatar, ...patch } }));
  const others = useBots()
    .filter((b) => b.id !== bot.id && b.status !== "dismissed")
    .map((b) => normalizeAvatar(b.avatar, b.id));
  const shuffle = () => avatar(pickAvatar([...others, draft.avatar], String(Math.random())));
  const own = projects.filter((p) => !p.assistant);
  const sources = useInbox("all").state.sources.filter((x) => x.service !== "google-calendar");
  const watch = (patch: Partial<BotWatch>) =>
    setDraft((d) => ({ ...d, watch: { ...d.watch, ...patch } }));
  const serializedMemory = serializeBotMemory(draft.memorySections);
  const memoryChars = serializedMemory.length;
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
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await call("bot_control", {
          projectId: "",
          operation,
          input: { id: bot.id, revision: bot.revision, patch },
        });
        refreshBots();
        if (operation === "save") onDone();
      },
      (e) => {
        setError(errorMessage(e, "봇 설정을 저장하지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  function save() {
    if (memoryChars > 8000) {
      setError("봇 기억 전체 분량은 8,000자 이하여야 해요.");
      return;
    }
    const patch = minimal
      ? { dailyReport: draft.dailyReport, autonomy: draft.autonomy }
      : {
          name: draft.name.trim(),
          responsibility: draft.responsibility.trim(),
          provider: draft.provider,
          memory: serializedMemory,
          scope: draft.scope,
          avatar: draft.avatar,
          watch: draft.watch,
          dailyReport: draft.dailyReport,
          autonomy: draft.autonomy,
        };
    void run("save", patch);
  }
  const scope = draft.scope;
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
          <fieldset className="bot-memory-fieldset">
            <legend>
              기억 4칸
              <small className={memoryChars > 8000 ? "is-over" : ""}>
                {memoryChars.toLocaleString()} / 8,000자
              </small>
            </legend>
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
                  setMemorySlot("soul", p.after);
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
            <Tabs value={memoryTab} onValueChange={(value) => setMemoryTab(value as BotMemorySlot)}>
              <TabsList aria-label="봇 기억 4칸">
                {SECTION_META.map((section) => (
                  <TabsTrigger key={section.key} value={section.key}>
                    {section.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {SECTION_META.map((section) => (
                <TabsContent key={section.key} value={section.key} className="bot-memory-panel">
                  <small className="bot-memory-hint">{section.hint}</small>
                  <Textarea
                    aria-label={`${section.label} 기억`}
                    maxLength={8000}
                    value={draft.memorySections[section.key]}
                    disabled={!canExecute}
                    onChange={(e) => setMemorySlot(section.key, e.target.value)}
                  />
                </TabsContent>
              ))}
            </Tabs>
          </fieldset>
          <fieldset>
            <legend>범위</legend>
            <RadioGroup
              className="bot-choice"
              label="범위"
              value={scope.kind}
              disabled={!canExecute}
              onValueChange={(kind) =>
                set(
                  "scope",
                  kind === "all"
                    ? { kind }
                    : kind === "orgs"
                      ? { kind, orgs: scope.kind === "orgs" ? scope.orgs : [] }
                      : {
                          kind: "projects",
                          ids:
                            scope.kind === "projects" ? scope.ids : [bot.projectId].filter(Boolean),
                        },
                )
              }
            >
              {(
                [
                  ["all", "전체"],
                  ["orgs", "조직"],
                  ["projects", "프로젝트"],
                ] as const
              ).map(([kind, label]) => (
                <Radio key={kind} value={kind}>
                  {label}
                </Radio>
              ))}
            </RadioGroup>
            {scope.kind === "orgs" && (
              <div className="bot-choice">
                {TAGS.map((org) => (
                  <Checkbox
                    key={org}
                    checked={scope.orgs.includes(org)}
                    disabled={!canExecute}
                    onChange={(on) =>
                      set("scope", {
                        kind: "orgs",
                        orgs: on ? [...scope.orgs, org] : scope.orgs.filter((o) => o !== org),
                      })
                    }
                  >
                    {org}
                  </Checkbox>
                ))}
              </div>
            )}
            {scope.kind === "projects" && (
              <div className="bot-project-picks">
                {own.map((p) => (
                  <Checkbox
                    key={p.id}
                    checked={scope.ids.includes(p.id)}
                    disabled={!canExecute}
                    onChange={(on) =>
                      set("scope", {
                        kind: "projects",
                        ids: on ? [...scope.ids, p.id] : scope.ids.filter((id) => id !== p.id),
                      })
                    }
                  >
                    <span>{p.name}</span>
                    <small>{p.org}</small>
                  </Checkbox>
                ))}
                {!own.length && <small>연결한 프로젝트가 없어요.</small>}
              </div>
            )}
          </fieldset>
          <fieldset className="bot-watch">
            <legend>알림 맡기기</legend>
            <small>
              고른 연결로 알림이 오면 이 봇에 표시돼요. 예: CS 메일 계정만 골라 두면, 새 문의 메일이
              오면 봇이 편지를 들고 알려 줘요.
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
                      {x.service} · {x.org}
                    </small>
                  </Checkbox>
                ))}
              </div>
            ) : (
              <small>알림함에 연결된 계정이 없어요. 알림함에서 먼저 연결해 주세요.</small>
            )}
            {draft.watch.sources.length > 0 && (
              <div className="bot-settings-row bot-watch-filters">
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
                {BOT_TAILS.map((t) => (
                  <Pressable
                    type="button"
                    key={t.id}
                    aria-pressed={draft.avatar.tail === t.id}
                    aria-label={t.label}
                    title={t.label}
                    disabled={!canExecute}
                    onClick={() => avatar({ tail: t.id })}
                  >
                    <BotAvatar spec={{ ...draft.avatar, tail: t.id }} mood="idle" size={36} />
                  </Pressable>
                ))}
              </fieldset>
              <fieldset className="bot-colors" data-block="div" aria-label="색">
                {BOT_COLORS.map((c) => (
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
          <div className="bot-settings-row">
            <span>실행기</span>
            <Select
              label="실행기"
              value={draft.provider}
              disabled={!canExecute}
              onValueChange={(v) => set("provider", v as Draft["provider"])}
              options={[
                { value: "claude", label: "Claude Code" },
                { value: "codex", label: "Codex" },
                { value: "gemini", label: "Gemini" },
              ]}
            />
          </div>
        </>
      )}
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
          {AUTONOMY.map((a) => (
            <Radio key={a.id} value={a.id}>
              <span>
                <strong>{a.label}</strong>
                <small>{a.hint}</small>
              </span>
            </Radio>
          ))}
        </RadioGroup>
      </fieldset>
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      <div className="bot-actions">
        <Button disabled={!canExecute || busy || memoryChars > 8000}>저장</Button>
        <Button type="button" variant="outline" onClick={onDone}>
          닫기
        </Button>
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
