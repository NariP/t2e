import { AddonFrame } from "@/features/addons/AddonFrame";
import { isAddonView } from "@/features/addons/frame-document";
import { addonName } from "@/features/addons/names";
import { library } from "@/features/artifacts/client";
import { type Text, useDisplayLanguage, useText } from "@/features/organizations/language";
import { draftChanges, draftRows, flowSteps, kindName } from "@/lib/addon-draft";
import type { AddonDraftReply } from "@/lib/ipc.generated";
import { call, remoteWorkspace } from "@/lib/workspace";
import { useState } from "react";
import { notifyMacOnly } from "../mac-only";
import { requestSettingsTab } from "../settings-panel";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { StatusBadge, type StatusTone } from "../ui/status-badge";
import { reviewBadge, useReviewCard } from "./use-review-card";
import { FlowButton } from "./workflow-flow";
import { CodeFold } from "./workflow-parts";
import "./addon-draft.css";

const states = (t: Text): Partial<Record<string, { tone: StatusTone; label: string }>> => ({
  draft: { tone: "warning", label: t("Not saved", "저장 전") },
  saved: { tone: "success", label: t("Saved", "저장함") },
  discarded: { tone: "neutral", label: t("Closed", "닫음") },
});

function failurePrefix(t: Text, loadError: unknown, exportError: unknown) {
  if (loadError != null) return t("Couldn't load the draft.", "초안을 불러오지 못했어요.");
  if (exportError != null) return t("Couldn't export.", "내보내지 못했어요.");
  return t("Couldn't save the draft.", "초안을 저장하지 못했어요.");
}

const readDraft = (id: string) => call("addon_draft_review", { id });

export function ChatAddonDraft({ id, canExecute }: { id: string; canExecute: boolean }) {
  const t = useText();
  const language = useDisplayLanguage();
  const { review, loadError, failure, busy, update, run, live } = useReviewCard<
    AddonDraftReply,
    "decide" | "export"
  >(readDraft, id);
  const [exported, setExported] = useState("");
  const decide = (decision: "save" | "discard") => {
    if (!review || !canExecute) return;
    return run("decide", async () => {
      const next = await call("addon_draft_decide", {
        id,
        decision,
        context: review.context,
      });
      update(next);
    });
  };
  const exportIt = () => {
    if (!review || !canExecute) return;
    if (remoteWorkspace) return notifyMacOnly(t("Export", "내보내기"));
    return run("export", async () => {
      if (!review.artifactId) return;
      const folder = await library.export(review.artifactId, review.context);
      if (live()) setExported(folder);
    });
  };
  const openInstall = () => {
    requestSettingsTab("addons");
  };
  const exportError = failure?.action === "export" ? failure.error : null;
  const failed = loadError ?? failure?.error ?? null;
  const manifest = review?.bundle.manifest;
  const drafting = review?.state === "draft";
  const badge = reviewBadge(failed != null, review ? (states(t)[review.state] ?? null) : null);
  const kind = (review && kindName(t, review.kind)) || t("Creation", "제작물");
  const rows = review ? draftRows(review.bundle, t, language) : [];
  const name = manifest ? addonName(manifest, language) : kind;
  const changes = review?.previous ? draftChanges(review.previous, review.bundle, t) : [];
  const flow = flowSteps(manifest && "steps" in manifest ? manifest.steps : undefined);
  const panel = manifest?.kind === "addon" ? manifest.panels[0] : undefined;
  const view = panel && review ? review.bundle.files[panel.entry] : undefined;
  return (
    <section
      className="chat-block addon-draft-card"
      aria-label={t("{kind} draft", "{kind} 초안", { kind })}
    >
      <header className="addon-draft-title">
        <strong>{manifest ? `${name} ${manifest.version}` : kind}</strong>
        {review && <StatusBadge tone="neutral">{kind}</StatusBadge>}
        {badge && <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
        {flow.length > 0 && (
          <FlowButton title={name} load={async () => ({ title: name, steps: flow })} />
        )}
      </header>
      {!review && !loadError && <output>{t("Checking the draft…", "초안을 확인하는 중…")}</output>}
      {review?.base && (
        <p className="addon-draft-line">
          {t(
            "Edits the original ‘{name}’ (revision {revision}).",
            "‘{name}’ 원본(판 {revision})을 고쳐요.",
            { name: review.base.name, revision: review.base.revision },
          )}
        </p>
      )}
      {rows.length > 0 && (
        <dl className="addon-draft-rows" aria-label={t("Contents", "내용")}>
          {rows.map((row, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 초안 내용은 순서가 바뀌지 않는 고정 목록이다
            <div key={index} className="contents">
              <dt>{row.label}</dt>
              <dd>
                {row.value}
                {row.code && <CodeFold title={t("View code", "코드 보기")} source={row.code} />}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {changes.length > 0 && (
        <ul className="addon-draft-changes" aria-label={t("Changes", "바뀌는 내용")}>
          {changes.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
      )}
      {panel && isAddonView(view) && (
        <AddonFrame
          title={t("{title} preview", "{title} 미리보기", { title: panel.title })}
          view={view}
        />
      )}
      {drafting && (
        <small>
          {t(
            "Nothing is created or changed in the original until you save. The installed and published copies stay as they are.",
            "저장하기 전에는 원본을 만들거나 바꾸지 않아요. 설치본과 배포본도 그대로예요.",
          )}
        </small>
      )}
      {drafting && canExecute && (
        <div className="addon-draft-buttons">
          <Button size="sm" disabled={busy} onClick={() => void decide("save")}>
            {t("Save", "저장")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("discard")}
          >
            {t("Close", "닫기")}
          </Button>
        </div>
      )}
      {review?.state === "saved" && (
        <>
          <output data-inline="small">
            {review.base
              ? t(
                  "Applied to the original. Export to update the published copy.",
                  "원본에 반영했어요. 내보내야 배포본이 바뀌어요.",
                )
              : t(
                  "Saved as the original. Export to update the published copy.",
                  "원본으로 저장했어요. 내보내야 배포본이 바뀌어요.",
                )}
          </output>
          {canExecute && review.artifactId && (
            <div className="addon-draft-buttons">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void exportIt()}>
                {t("Export", "내보내기")}
              </Button>
              {exported && review.kind === "addon" && (
                <Button size="sm" variant="outline" onClick={openInstall}>
                  {t("Open add-on install", "애드온 설치 열기")}
                </Button>
              )}
            </div>
          )}
          {exported && (
            <output className="addon-draft-line">
              {t("Exported folder: {folder}", "내보낸 폴더: {folder}", { folder: exported })}
            </output>
          )}
        </>
      )}
      {review?.state === "discarded" && (
        <output data-inline="small">
          {t("Closed without saving.", "닫았어요. 저장하지 않았어요.")}
        </output>
      )}
      {failed != null && (
        <ErrorLine error={failed} failed={failurePrefix(t, loadError, exportError)} />
      )}
    </section>
  );
}
