import { ErrorLine } from "@/components/ui/error-line";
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
  return errorMessage(reason, "프로젝트 폴더를 확인하지 못했어요.");
}

export function OpenProjectFolder({
  project,
  thread,
  name,
}: { project: string; thread?: string; name?: string }) {
  const [error, setError] = useState("");
  if (!localFolders) return name ? <Folder size={14} /> : null;
  return (
    <>
      <Button
        variant={name ? "ghost" : "outline"}
        type="button"
        title="Finder에서 열기"
        aria-label={name ? `${name} Finder에서 열기` : undefined}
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
        {name ? <Folder /> : "Finder에서 열기"}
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

export function DefaultProjectFolder({ org }: { org: string }) {
  const [path, setPath] = useState("");
  const [open, setOpen] = useState(false);
  const { busy, error, run: execute } = useAction("");
  function update(change: boolean) {
    void execute(async () => {
      const parent = change ? await pickFolder() : undefined;
      if (parent === null) return;
      const info = await projectFolder<{ path: string }>({ org, parent });
      setPath(info.path);
    }, folderError);
  }
  if (!localFolders) return null;
  return (
    <div className="min-w-0">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) update(false);
        }}
      >
        기본 폴더
      </Button>
      {open && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-all">{path}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => update(true)}
          >
            폴더 변경
          </Button>
          <ErrorLine>{error}</ErrorLine>
        </div>
      )}
    </div>
  );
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
          <p>조직 · {preview.org}</p>
          {preview.bot && <p>이 봇이 작업할 수 있는 프로젝트에 추가해요.</p>}
          <p className="break-all">만들 위치 · {preview.target}</p>
          <Button type="button" variant="outline" disabled={pending} onClick={change}>
            위치 변경
          </Button>
          {preview.names.length > 0 && (
            <>
              <p className="break-all">
                {preview.names.join(", ")} · 파일 {preview.count}개 · {formatBytes(preview.bytes)}
              </p>
              <Checkbox
                checked={moveFiles}
                disabled={pending || !!preview.warning}
                onChange={setMove}
              >
                지금 파일도 옮기기
              </Checkbox>
            </>
          )}
          <ErrorLine>{preview.warning}</ErrorLine>
        </>
      )}
      <ErrorLine>{error}</ErrorLine>
      <div className="approval-actions inline-card-actions">
        <Button type="button" variant="outline" disabled={pending} onClick={() => answer(false)}>
          거절
        </Button>
        <Button type="button" disabled={pending || !preview} onClick={() => answer(true)}>
          이번만 허용
        </Button>
      </div>
    </div>
  );
}
