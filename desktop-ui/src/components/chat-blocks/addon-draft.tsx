import { AddonFrame } from "@/features/addons/AddonFrame";
import { isAddonView } from "@/features/addons/frame-document";
import { library } from "@/features/artifacts/client";
import { type AddonDraftReview, KIND_NAMES, draftChanges, draftRows } from "@/lib/addon-draft";
import { attempt } from "@/lib/attempt";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { requestSettingsTab } from "../settings-panel";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { StatusBadge, type StatusTone } from "../ui/status-badge";
import "./addon-draft.css";

const STATES: Record<AddonDraftReview["state"], { tone: StatusTone; label: string }> = {
  draft: { tone: "warning", label: "저장 전" },
  saved: { tone: "success", label: "저장함" },
  discarded: { tone: "neutral", label: "닫음" },
};

function failurePrefix(loadError: unknown, exportError: unknown) {
  if (loadError != null) return "초안을 불러오지 못했어요.";
  if (exportError != null) return "내보내지 못했어요.";
  return "초안을 저장하지 못했어요.";
}

export function ChatAddonDraft({ id, canExecute }: { id: string; canExecute: boolean }) {
  const [review, setReview] = useState<AddonDraftReview | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [decideError, setDecideError] = useState<unknown>(null);
  const [exportError, setExportError] = useState<unknown>(null);
  const [exported, setExported] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const live = useRef(true);
  const load = useCallback(async () => {
    await attempt(
      async () => {
        const next = await call<AddonDraftReview>("addon_draft_review", { id });
        if (!live.current) return;
        setReview(next);
        setLoadError(null);
      },
      (e) => {
        if (live.current) setLoadError(e);
      },
    );
  }, [id]);
  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);
  async function run(work: () => Promise<void>, fail: (e: unknown) => void) {
    if (lock.current || !review || !canExecute) return;
    lock.current = true;
    setBusy(true);
    setDecideError(null);
    setExportError(null);
    await attempt(
      work,
      (e) => {
        if (live.current) fail(e);
      },
      () => {
        lock.current = false;
        if (live.current) setBusy(false);
      },
    );
  }
  const decide = (decision: "save" | "discard") =>
    run(async () => {
      if (!review) return;
      const next = await call<AddonDraftReview>("addon_draft_decide", {
        id,
        decision,
        context: review.context,
      });
      if (live.current) setReview(next);
    }, setDecideError);
  const exportIt = () =>
    run(async () => {
      if (!review?.artifactId) return;
      const context = review.context.project
        ? { organization: review.context.organization, project: review.context.project }
        : { organization: review.context.organization };
      const folder = await library.export(review.artifactId, context);
      if (live.current) setExported(folder);
    }, setExportError);
  const openInstall = () => {
    requestSettingsTab("addons");
  };
  const failed = loadError ?? decideError ?? exportError;
  const manifest = review?.bundle.manifest;
  const drafting = review?.state === "draft";
  const state = review ? STATES[review.state] : null;
  const kind = review ? KIND_NAMES[review.kind] : "제작물";
  const rows = review ? draftRows(review.bundle) : [];
  const changes = review?.previous ? draftChanges(review.previous, review.bundle) : [];
  const panel = manifest?.panels?.[0];
  const view = panel && review ? review.bundle.files[panel.entry] : undefined;
  return (
    <section className="chat-block addon-draft-card" aria-label={`${kind} 초안`}>
      <header className="addon-draft-title">
        <strong>{manifest ? `${manifest.name} ${manifest.version}` : kind}</strong>
        {review && <StatusBadge tone="neutral">{kind}</StatusBadge>}
        {failed != null ? (
          <StatusBadge tone="error">다시 확인 필요</StatusBadge>
        ) : (
          state && <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
        )}
      </header>
      {!review && !loadError && <output>초안을 확인하는 중…</output>}
      {review?.base && (
        <p className="addon-draft-line">
          ‘{review.base.name}’ 원본(판 {review.base.revision})을 고쳐요.
        </p>
      )}
      {rows.length > 0 && (
        <dl className="addon-draft-rows" aria-label="내용">
          {rows.map((row, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 초안 내용은 순서가 바뀌지 않는 고정 목록이다
            <div key={index} className="contents">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {changes.length > 0 && (
        <ul className="addon-draft-changes" aria-label="바뀌는 내용">
          {changes.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
      )}
      {panel && isAddonView(view) && <AddonFrame title={`${panel.title} 미리보기`} view={view} />}
      {drafting && (
        <small>저장하기 전에는 원본을 만들거나 바꾸지 않아요. 설치본과 배포본도 그대로예요.</small>
      )}
      {drafting && canExecute && (
        <div className="addon-draft-buttons">
          <Button size="sm" disabled={busy} onClick={() => void decide("save")}>
            저장
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("discard")}
          >
            닫기
          </Button>
        </div>
      )}
      {review?.state === "saved" && (
        <>
          <output data-inline="small">
            {review.base ? "원본에 반영했어요." : "원본으로 저장했어요."} 내보내야 배포본이
            바뀌어요.
          </output>
          {canExecute && review.artifactId && (
            <div className="addon-draft-buttons">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void exportIt()}>
                내보내기
              </Button>
              {exported && review.kind === "addon" && (
                <Button size="sm" variant="outline" onClick={openInstall}>
                  애드온 설치 열기
                </Button>
              )}
            </div>
          )}
          {exported && <output className="addon-draft-line">내보낸 폴더: {exported}</output>}
        </>
      )}
      {review?.state === "discarded" && (
        <output data-inline="small">닫았어요. 저장하지 않았어요.</output>
      )}
      {failed != null && (
        <ErrorLine error={failed} failed={failurePrefix(loadError, exportError)} />
      )}
    </section>
  );
}
