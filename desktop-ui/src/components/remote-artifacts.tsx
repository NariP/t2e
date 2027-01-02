import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatBytes, formatDateTime, localDateKey } from "@/lib/format";
import type {
  ProjectArtifact as Artifact,
  OpenPreview,
  PreviewInfo as Preview,
} from "@/lib/ipc.generated";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
function PreviewImage({ url, name }: { url: string; name: string }) {
  const t = useText();
  const [failed, setFailed] = useState(false);
  return failed ? (
    <ErrorLine>
      {t(
        "Couldn't load the image. Tap ‘Reopen preview’ below to try again.",
        "이미지를 불러오지 못했어요. 아래 ‘미리보기 새로 열기’를 눌러 다시 시도해 주세요.",
      )}
    </ErrorLine>
  ) : (
    <img src={url} alt={name} onError={() => setFailed(true)} />
  );
}
function renderPreview(opened: OpenPreview, text: string, t: Text) {
  switch (opened.preview.kind) {
    case "image":
      return <PreviewImage key={opened.url} url={opened.url} name={opened.preview.name ?? ""} />;
    case "video":
      return (
        // biome-ignore lint/a11y/useMediaCaption: 생성하거나 첨부한 미디어라 자막 파일이 없다
        <video src={opened.url} controls playsInline preload="metadata" />
      );
    case "audio":
      return (
        // biome-ignore lint/a11y/useMediaCaption: 생성하거나 첨부한 미디어라 자막 파일이 없다
        <audio src={opened.url} controls preload="metadata" />
      );
    case "html":
      return (
        <iframe src={opened.url} title={opened.preview.name ?? undefined} sandbox="allow-scripts" />
      );
    case "pdf":
      return <iframe src={opened.url} title={opened.preview.name ?? undefined} />;
    case "text":
      return <pre>{text}</pre>;
    default:
      return <p>{t("Download this file to open it.", "이 파일은 다운로드해서 열어 주세요.")}</p>;
  }
}

function fileCount(t: Text, count: number) {
  return count === 1 ? t("1 file", "1개 파일") : t("{count} files", "{count}개 파일", { count });
}

export function RemoteArtifacts({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  const t = useText();
  const [date, setDate] = useState(localDateKey);
  const [items, setItems] = useState<Artifact[]>([]);
  const [saved, setSaved] = useState<Preview[]>([]);
  const [opened, setOpened] = useState<OpenPreview | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const openSequence = useRef(0);
  const loadKey = `${projectId}\n${date}`;
  const [shownKey, setShownKey] = useState(loadKey);
  if (shownKey !== loadKey) {
    setShownKey(loadKey);
    setOpened(null);
    setText("");
    setError("");
  }
  const loadArtifacts = useCallback(
    async (reset = false) => {
      const seq = ++openSequence.current;
      if (reset) {
        setOpened(null);
        setText("");
        setError("");
      }
      if (!projectId) return;
      await Promise.all([
        call("project_artifacts", { projectId, date }),
        call("preview_list", { projectId }),
      ])
        .then(([a, p]) => {
          if (seq === openSequence.current) {
            setItems(a);
            setSaved(p);
          }
        })
        .catch((e) => {
          if (seq === openSequence.current)
            setError(
              errorMessage(e, t("Couldn't load the output.", "산출물을 불러오지 못했어요.")),
            );
        });
    },
    [projectId, date, t],
  );
  useEffect(() => {
    void loadArtifacts();
    return () => {
      openSequence.current++;
    };
  }, [loadArtifacts]);
  async function show(id: string) {
    const seq = ++openSequence.current;
    setBusy(true);
    setError("");
    setText("");
    return await attempt(
      async () => {
        const result = await call("preview_open", { id, projectId });
        if (seq !== openSequence.current) return;
        setOpened(result);
        if (result.preview.kind === "text") {
          const response = await fetch(result.url);
          if (!response.ok)
            throw Error(t("Couldn't open the document.", "문서를 열지 못했습니다."));
          const content = await response.text();
          if (seq === openSequence.current) setText(content);
        }
      },
      (e) => {
        if (seq === openSequence.current)
          setError(errorMessage(e, t("Couldn't load the output.", "산출물을 불러오지 못했어요.")));
      },
      () => {
        if (seq === openSequence.current) setBusy(false);
      },
    );
  }
  const requested = useRef(false);
  const showNow = useEffectEvent(show);
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("preview");
    if (id && !requested.current && saved.some((p) => p.id === id)) {
      requested.current = true;
      void showNow(id);
    }
  }, [saved]);
  async function create(path: string) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const p = await call("preview_create", { projectId, path });
        setSaved((old) => [p, ...old.filter((x) => x.id !== p.id)]);
        await show(p.id);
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
        setBusy(false);
      },
    );
  }
  async function remove(id: string) {
    setBusy(true);
    await attempt(
      async () => {
        await call("preview_remove", { id });
        setSaved((s) => s.filter((p) => p.id !== id));
        if (opened?.preview.id === id) setOpened(null);
        setPending(null);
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
        setBusy(false);
      },
    );
  }
  return (
    <section className="remote-artifacts">
      <div className="tool-controls">
        <h2>{t("Output", "결과물")}</h2>
        <DatePicker label={t("Output date", "결과물 날짜")} value={date} onChange={setDate} />
        <Button variant="ghost" disabled={busy} onClick={() => void loadArtifacts(true)}>
          {t("Refresh", "새로고침")}
        </Button>
      </div>
      <p>
        {t(
          "Project files changed on the chosen date. Previews are kept as copies; update one to see the latest result at the same link.",
          "선택한 날짜에 수정된 프로젝트 파일입니다. 미리보기는 복사본으로 보관하며, 갱신하면 같은 링크에서 최신 결과를 볼 수 있어요.",
        )}
      </p>
      <ErrorLine>{error}</ErrorLine>
      {opened && (
        <article className="remote-preview">
          <header>
            <strong>{opened.preview.name}</strong>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("Close preview", "미리보기 닫기")}
              onClick={() => {
                openSequence.current++;
                setOpened(null);
                setBusy(false);
              }}
            >
              ×
            </Button>
          </header>
          <div className="remote-preview-stage">{renderPreview(opened, text, t)}</div>
          <div className="tool-controls">
            <a href={`${opened.url}?download=1`} download={opened.preview.name ?? undefined}>
              {t("Download", "다운로드")}
            </a>
            <Button disabled={busy} variant="ghost" onClick={() => void show(opened.preview.id)}>
              {t("Reopen preview", "미리보기 새로 열기")}
            </Button>
          </div>
          {opened.preview.warnings.length > 0 && (
            <details>
              <summary>{t("About referenced files", "참조 파일 안내")}</summary>
              {opened.preview.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </details>
          )}
          {opened.preview.kind === "html" && (
            <small>
              {t(
                "Includes HTML, CSS, images and local scripts. Outside APIs and sign-ins don't run in this preview.",
                "HTML·CSS·이미지·로컬 스크립트를 포함해요. 외부 API와 로그인은 이 미리보기에서 실행하지 않습니다.",
              )}
            </small>
          )}
        </article>
      )}
      {saved.length > 0 && (
        <section>
          <h3>{t("Saved previews", "보관한 미리보기")}</h3>
          {saved.map((p) => (
            <div className="remote-artifact-row" key={p.id}>
              <div>
                <strong>{p.name}</strong>
                <small>
                  {fileCount(t, p.files.length)} · {formatDateTime(p.modified * 1000)}
                </small>
              </div>
              <Button variant="ghost" disabled={busy} onClick={() => void show(p.id)}>
                {t("Open", "열기")}
              </Button>
              {canEdit && (
                <Button variant="ghost" disabled={busy} onClick={() => void create(p.source)}>
                  {t("Update", "갱신")}
                </Button>
              )}
              {canEdit && (
                <Button variant="ghost" disabled={busy} onClick={() => setPending(p.id)}>
                  {t("Remove", "제거")}
                </Button>
              )}
            </div>
          ))}
        </section>
      )}
      {canEdit && pending && (
        <div className="tool-card">
          <p>
            {t(
              "Remove the preview copy and its link? The original file stays.",
              "미리보기 복사본과 링크를 제거할까요? 원본 파일은 유지됩니다.",
            )}
          </p>
          <Button disabled={busy} onClick={() => void remove(pending)}>
            {t("Remove", "제거")}
          </Button>
          <Button variant="ghost" onClick={() => setPending(null)}>
            {t("Cancel", "취소")}
          </Button>
        </div>
      )}
      <section>
        <h3>{t("Files from {date}", "{date} 파일", { date })}</h3>
        {items.map((item) => (
          <div className="remote-artifact-row" key={item.path}>
            <div>
              <strong>{item.name}</strong>
              <small>
                {item.kind} · {formatBytes(item.size)}
              </small>
            </div>
            {canEdit && (
              <Button variant="outline" disabled={busy} onClick={() => void create(item.path)}>
                {t("Preview", "미리보기")}
              </Button>
            )}
          </div>
        ))}
        {!items.length && <p>{t("No output for this date.", "이 날짜의 결과물이 없습니다.")}</p>}
      </section>
    </section>
  );
}
