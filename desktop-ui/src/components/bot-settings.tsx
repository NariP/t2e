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
import { botSaveFailed } from "./bot-home-policy";
import { BotMemoryFields, useBotMemory } from "./bot-memory-editor";
import { BotPermissionsFields, normalizeBotScope } from "./bot-permissions-fields";
import { BotTierField } from "./bot-tier-field";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input, Textarea } from "./ui/input";
import { Radio, RadioGroup } from "./ui/radio-group";
import { Pressable } from "./ui/rows";
import "./bots.css";

import {
  type SoulChangeNotice,
  SoulChangeNoticeBanner,
  SoulDiffCard,
  type SoulDiffProposal,
  normalizeSoulChangeNotice,
} from "./bot-soul-cards";
export {
  type SoulChangeNotice,
  SoulChangeNoticeBanner,
  SoulDiffCard,
  type SoulDiffProposal,
  computeSoulDiffLines,
  normalizeSoulChangeNotice,
} from "./bot-soul-cards";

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
      (e) => errorMessage(e, botSaveFailed),
    );
  }
  const needsProject = !minimal && draft.scope.kind === "projects" && !draft.scope.ids.length;
  const canSave = canExecute && !busy && !needsProject && !memory.overLimit;
  function save() {
    if (needsProject) return;
    if (memory.overLimit) {
      setError(
        t(
          "Bot memory must be 8,000 characters or fewer.",
          "봇 기억 줄 분량은 8,000자 이하여야 해요.",
        ),
      );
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
            {t("Name", "이름")}
            <Input
              required
              maxLength={80}
              value={draft.name}
              disabled={!canExecute}
              onChange={(e) => set("name", e.target.value)}
            />
          </label>
          <label>
            {t("Responsibility", "담당 업무")}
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
            <legend>{t("Hand over notifications", "알림 맡기기")}</legend>
            <small>
              {t(
                "Only new notifications that arrive after subscribing come in. ‘On its own’ posts a reply draft and ‘Suggest’ posts a reply direction to the chat. ‘Quiet’ only shows the notification. Sending always asks you first.",
                "구독한 뒤 도착한 새 알림만 받아요. ‘알아서’는 답장 초안을, ‘제안’은 답장 방향을 대화에 올려요. ‘조용히’는 알림만 표시해요. 전송 전에는 항상 확인받아요.",
              )}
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
              <small>
                {t(
                  "No accounts are linked to the Inbox. Connect one in the Inbox first.",
                  "알림함에 연결된 계정이 없어요. 알림함에서 먼저 연결해 주세요.",
                )}
              </small>
            )}
            {draft.watch.sources.length > 0 && (
              <div className="bot-settings-row bot-watch-filters">
                <Checkbox
                  checked={!!draft.watch.importantOnly}
                  disabled={!canExecute}
                  onChange={(on) => watch({ importantOnly: on })}
                >
                  {t(
                    "Only important notifications (for {service}, only ones that need a reply)",
                    "중요한 알림만 받기 ({service}은 답이 필요한 알림만)",
                    { service: "Slack" },
                  )}
                </Checkbox>
                <label>
                  {t("Sender", "보낸 사람")}
                  <Input
                    value={draft.watch.from ?? ""}
                    disabled={!canExecute}
                    placeholder={t(
                      "Empty means all · Separate several with commas",
                      "비우면 전부 · 쉼표로 여러 개",
                    )}
                    onChange={(e) => watch({ from: e.target.value })}
                  />
                </label>
                <label>
                  {t("Subject contains", "제목에 포함")}
                  <Input
                    value={draft.watch.subject ?? ""}
                    disabled={!canExecute}
                    placeholder={t(
                      "Empty means all · e.g. inquiry, refund",
                      "비우면 전부 · 예: 문의, 환불",
                    )}
                    onChange={(e) => watch({ subject: e.target.value })}
                  />
                </label>
              </div>
            )}
          </fieldset>
          <fieldset className="bot-character">
            <legend>{t("Character", "캐릭터")}</legend>
            <BotAvatar
              spec={draft.avatar}
              mood="idle"
              size={88}
              label={t("Character preview", "캐릭터 미리보기")}
            />
            <div className="bot-character-fields">
              <fieldset className="bot-tails" data-block="div" aria-label={t("Tail", "꼬리")}>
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
              <fieldset className="bot-colors" data-block="div" aria-label={t("Color", "색")}>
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
                {t("Pick one unlike other bots", "다른 봇과 겹치지 않게 고르기")}
              </Button>
            </div>
          </fieldset>
        </>
      )}
      <BotTierField bot={bot} disabled={!canExecute} />
      <fieldset>
        <legend>{t("Daily report", "일일 보고")}</legend>
        <div className="bot-settings-row">
          <Checkbox
            className="bot-inline"
            checked={draft.dailyReport.enabled}
            disabled={!canExecute}
            onChange={(on) => set("dailyReport", { ...draft.dailyReport, enabled: on })}
          >
            {t("Post a daily wrap-up to Today", "오늘에 하루 정리 올리기")}
          </Checkbox>
          <Input
            type="time"
            size="sm"
            aria-label={t("Report time", "보고 시각")}
            value={draft.dailyReport.time}
            disabled={!canExecute || !draft.dailyReport.enabled}
            onChange={(e) => set("dailyReport", { ...draft.dailyReport, time: e.target.value })}
          />
        </div>
      </fieldset>
      <fieldset>
        <legend>{t("Initiative", "능동성")}</legend>
        <RadioGroup
          className="bot-autonomy"
          label={t("Initiative", "능동성")}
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
        <Button disabled={!canSave}>{t("Save", "저장")}</Button>
        {["active", "paused"].includes(bot.status) && (
          <Button
            type="button"
            variant="outline"
            disabled={!canExecute || busy}
            onClick={() => void run(bot.status === "active" ? "pause" : "activate")}
          >
            {bot.status === "active" ? <Pause size={15} /> : <Play size={15} />}
            {bot.status === "active" ? t("Pause", "일시정지") : t("Resume", "다시 시작")}
          </Button>
        )}
      </div>
    </form>
  );
}
