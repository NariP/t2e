import { CopyButton } from "@/components/copy-button";
import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatBytes, localDateKey } from "@/lib/format";
import type { ProjectArtifact as Artifact } from "@/lib/ipc.generated";
import { call } from "@/lib/workspace";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { MediaPreviewButton } from "./media-preview";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
export function ProjectArtifacts({ projectId }: { projectId: string }) {
  const t = useText();
  const [phoneUrl, setPhoneUrl] = useState("");
  const [phoneBusy, setPhoneBusy] = useState(false);
  async function phone(item: Artifact) {
    setPhoneBusy(true);
    setError("");
    await attempt(
      async () => {
        const preview = await call("preview_create", {
          projectId,
          path: item.path,
        });
        setPhoneUrl(preview.url);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't finish the output action.", "산출물 작업을 마치지 못했어요."),
          ),
        );
      },
      () => {
        setPhoneBusy(false);
      },
    );
  }
  const [date, setDate] = useState(localDateKey);
  const [items, setItems] = useState<Artifact[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Artifact | null>(null);
  const seqRef = useRef(0);
  const loadKey = `${projectId}\n${date}`;
  const [shownKey, setShownKey] = useState(loadKey);
  if (shownKey !== loadKey) {
    setShownKey(loadKey);
    setItems([]);
    setPending(null);
    setError("");
  }
  function loadArtifacts(targetProjectId: string, targetDate: string, reset = false) {
    const seq = ++seqRef.current;
    if (reset) {
      setItems([]);
      setPending(null);
      setError("");
    }
    void call("project_artifacts", { projectId: targetProjectId, date: targetDate })
      .then((x) => {
        if (seq === seqRef.current) setItems(x);
      })
      .catch((e) => {
        if (seq === seqRef.current)
          setError(
            errorMessage(
              e,
              t("Couldn't load the project output.", "프로젝트 산출물을 불러오지 못했어요."),
            ),
          );
      });
  }
  const syncArtifacts = useEffectEvent((targetProjectId: string, targetDate: string) => {
    loadArtifacts(targetProjectId, targetDate);
  });
  useEffect(() => {
    syncArtifacts(projectId, date);
    return () => {
      seqRef.current++;
    };
  }, [projectId, date]);
  async function act(item: Artifact, action: string) {
    setError("");
    await attempt(
      async () => {
        await call("artifact_action", { projectId, item, action });
        loadArtifacts(projectId, date, true);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't finish the output action.", "산출물 작업을 마치지 못했어요."),
          ),
        );
      },
    );
  }
  return (
    <div className="tool-pane">
      <h2>{t("Today's output", "오늘의 결과물")}</h2>
      <p>
        {t(
          "Images, videos and documents changed on the chosen date. Files made in other apps are included, so they aren't claimed as output of a particular session. Hidden and build folders are skipped, and up to 30,000 paths are checked.",
          "선택한 날짜에 수정된 이미지·영상·문서입니다. 다른 앱에서 만든 파일도 포함되며 특정 세션의 생성물로 단정하지 않아요. 숨김·빌드 폴더를 제외하고 최대 30,000개 경로를 확인해요.",
        )}
      </p>
      <div className="tool-controls">
        <DatePicker label={t("Output date", "결과물 날짜")} value={date} onChange={setDate} />
        <Button variant="outline" onClick={() => loadArtifacts(projectId, date, true)}>
          {t("Refresh", "새로고침")}
        </Button>
      </div>
      <ErrorLine>{error}</ErrorLine>
      {phoneUrl && (
        <div className="tool-card">
          <strong>{t("Phone preview", "휴대폰 미리보기")}</strong>
          <p>
            {t(
              "Open this address on your connected phone.",
              "연결한 휴대폰에서 이 주소를 열어 주세요.",
            )}
          </p>
          <a style={{ overflowWrap: "anywhere" }} href={phoneUrl} target="_blank" rel="noreferrer">
            {phoneUrl}
          </a>
          <CopyButton
            variant="ghost"
            text={phoneUrl}
            onFailure={() =>
              setError(t("Copy the address yourself.", "주소를 직접 복사해 주세요."))
            }
          >
            {t("Copy address", "주소 복사")}
          </CopyButton>
        </div>
      )}
      {pending && (
        <div className="tool-card">
          <p>
            {t("Move {name} to the Trash?", "{name} 파일을 휴지통으로 옮길까요?", {
              name: pending.name ?? "",
            })}
          </p>
          <Button onClick={() => void act(pending, "trash")}>
            {t("Move to Trash", "휴지통으로 이동")}
          </Button>
          <Button variant="ghost" onClick={() => setPending(null)}>
            {t("Cancel", "취소")}
          </Button>
        </div>
      )}
      {items.map((item) => (
        <article className="tool-card" key={item.path}>
          <strong>{item.name}</strong>
          <p>
            {item.kind} · {formatBytes(item.size)}
          </p>
          {["image", "video", "audio"].includes(item.kind) && (
            <MediaPreviewButton
              item={{
                id: item.path,
                projectId,
                path: item.path,
                name: item.name ?? "",
                kind: item.kind as "image" | "video" | "audio",
                source: t("Project file", "프로젝트 파일"),
              }}
            />
          )}
          <Button variant="outline" disabled={phoneBusy} onClick={() => void phone(item)}>
            {t("View on phone", "폰에서 보기")}
          </Button>
          <Button variant="outline" onClick={() => void act(item, "reveal")}>
            {t("Show in Finder", "Finder에서 보기")}
          </Button>
          <Button variant="ghost" onClick={() => setPending(item)}>
            {t("Trash", "휴지통")}
          </Button>
        </article>
      ))}
      {!items.length && <p>{t("No output for this date.", "이 날짜의 결과물이 없습니다.")}</p>}
    </div>
  );
}
