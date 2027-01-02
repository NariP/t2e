import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { pickFolder, projectFolder } from "@/features/workspace/api";
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { formatBytes } from "@/lib/format";
import { useAction } from "@/lib/use-action";
import { nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { Folder } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";

export const localFolders = nativeWorkspace && !remoteWorkspace;
function folderError(reason: unknown) {
  return errorMessage(reason, {
    en: "Couldn't check the project folder.",
    ko: "프로젝트 폴더를 확인하지 못했어요.",
  });
}

export function OpenProjectFolder({
  project,
  thread,
  name,
  label,
}: { project: string; thread?: string; name?: string; label?: string }) {
  const t = useText();
  const [error, setError] = useState("");
  if (!localFolders) return name ? <Folder size={14} /> : null;
  return (
    <>
      <Button
        variant={name ? "ghost" : "outline"}
        type="button"
        title={t("Open in Finder", "Finder에서 열기")}
        aria-label={
          name ? t("Open {name} in Finder", "{name} Finder에서 열기", { name }) : undefined
        }
        size={name ? "icon-xs" : "xs"}
        onClick={(event) => {
          event.preventDefault();
          setError("");
          void attempt(
            () => projectFolder({ project, thread }),
            (reason) => setError(folderError(reason)),
          );
        }}
      >
        {name ? <Folder /> : label || t("Open in Finder", "Finder에서 열기")}
      </Button>
      <ErrorLine>{error}</ErrorLine>
    </>
  );
}

export function shortFolderPath(path: string) {
  return path.replace(/^\/Users\/[^/]+(?=\/|$)/u, "~");
}

export function useDefaultProjectFolder(org: string) {
  const [path, setPath] = useState("");
  const { busy, error, run: execute } = useAction("");
  useEffect(() => {
    if (!localFolders) return;
    let live = true;
    ignoreOptional(
      projectFolder<{ path: string }>({ org }).then((info) => {
        if (live && info?.path) setPath(info.path);
      }),
    );
    return () => {
      live = false;
    };
  }, [org]);
  function change() {
    void execute(async () => {
      const parent = await pickFolder();
      if (parent === null) return;
      const info = await projectFolder<{ path: string }>({ org, parent });
      setPath(info.path);
    }, folderError);
  }
  return { path, shortPath: path ? shortFolderPath(path) : "", busy, error, change };
}

function fileCount(t: Text, count: number) {
  return count === 1 ? t("1 file", "파일 1개") : t("{count} files", "파일 {count}개", { count });
}

type Preview = {
  bot: boolean;
  stamp: string;
  target: string;
  parent: string;
  names: string[];
  count: number;
  bytes: number;
  org: string;
  warning?: string;
};
export function ProjectCreationCard({
  decision,
  title,
  onAnswer,
}: {
  decision: string;
  title: string;
  onAnswer: (allow: boolean, answers: Record<string, string>) => Promise<void>;
}) {
  const t = useText();
  const [preview, setPreview] = useState<Preview>();
  const [moveFiles, setMove] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void projectFolder<Preview>({ decision }).then(
      (value) => {
        if (active) setPreview(value);
      },
      (reason) => {
        if (active) setError(folderError(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [decision]);
  function submit(work: () => Promise<void>) {
    setPending(true);
    setError("");
    void attempt(
      work,
      (reason) => setError(folderError(reason)),
      () => setPending(false),
    );
  }
  function change() {
    submit(async () => {
      const parent = await pickFolder();
      if (!parent) return;
      const next = await projectFolder<Preview>({ decision, parent });
      setMove(false);
      setPreview(next);
    });
  }
  function answer(allow: boolean) {
    submit(async () => {
      if (allow && preview)
        await projectFolder({
          decision,
          parent: preview.parent,
          target: preview.target,
          stamp: preview.stamp,
          moveFiles,
        });
      await onAnswer(allow, {});
    });
  }
  return (
    <div className="approval-card">
      <strong>{title}</strong>
      {preview && (
        <>
          <p>{t("Organization · {org}", "조직 · {org}", { org: preview.org })}</p>
          {preview.bot && (
            <p>
              {t(
                "Adds it to the projects this bot can work on.",
                "이 봇이 작업할 수 있는 프로젝트에 추가해요.",
              )}
            </p>
          )}
          <p className="break-all">
            {t("Location · {target}", "만들 위치 · {target}", { target: preview.target })}
          </p>
          <Button type="button" variant="outline" disabled={pending} onClick={change}>
            {t("Change location", "위치 변경")}
          </Button>
          {preview.names.length > 0 && (
            <>
              <p className="break-all">
                {preview.names.join(", ")} · {fileCount(t, preview.count)} ·{" "}
                {formatBytes(preview.bytes)}
              </p>
              <Checkbox
                checked={moveFiles}
                disabled={pending || !!preview.warning}
                onChange={setMove}
              >
                {t("Move the files now too", "지금 파일도 옮기기")}
              </Checkbox>
            </>
          )}
          <ErrorLine>{preview.warning}</ErrorLine>
        </>
      )}
      <ErrorLine>{error}</ErrorLine>
      <div className="approval-actions inline-card-actions">
        <Button type="button" variant="outline" disabled={pending} onClick={() => answer(false)}>
          {t("Deny", "거절")}
        </Button>
        <Button type="button" disabled={pending || !preview} onClick={() => answer(true)}>
          {t("Allow once", "이번만 허용")}
        </Button>
      </div>
    </div>
  );
}
