import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { useWorkspaceSelect } from "@/lib/bots";
import { codePlaces, samePlaces } from "@/lib/code-places";
import { type CodeTarget, codeView, useCodeTarget } from "@/lib/code-view";
import { errorMessage } from "@/lib/error-text";
import { call } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { HtmlView } from "./code-view/html-view";
import { MarkdownView } from "./code-view/markdown-view";
import { PageToggle, usePageView } from "./code-view/page-toggle";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Select } from "./ui/select";

type Content = { files?: string[]; text?: string; error?: string };
type Props = { projectId: string; target: CodeTarget };

async function loadCode({ projectId, target }: Props, t: Text): Promise<Content> {
  const scope = { projectId, sessionId: target.sessionId };
  if (target.path) {
    const file = await codeView(scope, "file", { path: target.path, diff: false });
    if ("skipped" in file.after)
      return {
        text: t(
          "The file is too large or isn't text. Check it on the Mac.",
          "파일이 너무 크거나 텍스트 형식이 아니에요. Mac에서 확인해 주세요.",
        ),
      };
    return { text: file.after.text || t("This file is empty.", "내용이 없는 파일이에요.") };
  }
  if (target.tab === "files") return codeView(scope, "files");
  const changes = await codeView(scope, "changes");
  return { files: changes.files.map((file) => file.path) };
}

function CodeBody({ projectId, target }: Props) {
  const t = useText();
  const [current, setCurrent] = useState(target);
  const [content, setContent] = useState<Content>();
  const [diff, setDiff] = useState(false);
  const page = usePageView(current.path ?? "");
  useEffect(() => {
    let live = true;
    const load = async () => {
      if (!diff) return loadCode({ projectId, target: current }, t);
      const result = await call("project_diff", { projectId });
      return {
        text:
          [result.status, result.diff].filter(Boolean).join("\n") ||
          t("No changes in the project folder.", "프로젝트 폴더에 변경 사항이 없어요."),
      };
    };
    void load()
      .then((value) => {
        if (live) setContent(value);
      })
      .catch((error) => {
        if (live)
          setContent({
            error: errorMessage(error, t("Couldn't load the code.", "코드를 불러오지 못했어요.")),
          });
      });
    return () => {
      live = false;
    };
  }, [projectId, current, diff, t]);
  function select(tab: CodeTarget["tab"], path?: string, summary = false) {
    setContent(undefined);
    setDiff(summary);
    setCurrent({ ...target, tab, path });
  }
  return (
    <>
      <div className="tool-controls">
        <Button variant="outline" onClick={() => select("changes")}>
          {t("Changed files", "변경 파일")}
        </Button>
        <Button variant="outline" onClick={() => select("files")}>
          {t("All files", "전체 파일")}
        </Button>
        <Button variant="outline" onClick={() => select("changes", undefined, true)}>
          {t("Project changes", "프로젝트 변경점")}
        </Button>
      </div>
      <div className="remote-code-body">
        {!content && <p>{t("Loading…", "불러오는 중…")}</p>}
        {content?.error && <ErrorLine>{content.error}</ErrorLine>}
        {content?.files?.length === 0 && <p>{t("No files to show.", "표시할 파일이 없어요.")}</p>}
        {content?.files?.map((path) => (
          <Button key={path} variant="ghost" onClick={() => select(current.tab, path)}>
            {path}
          </Button>
        ))}
        {current.path && <strong>{current.path}</strong>}
        {page.kind && <PageToggle kind={page.kind} mode={page.mode} onChange={page.choose} />}
        {page.drawn === "html" && current.path && (
          <HtmlView sessionId={current.sessionId} projectId={projectId} path={current.path} />
        )}
        {page.drawn === "markdown" && current.path && content?.text && (
          <MarkdownView
            sessionId={current.sessionId}
            projectId={projectId}
            path={current.path}
            text={content.text}
            onFile={(file) => select("files", file.path)}
          />
        )}
        {content?.text && !page.drawn && <pre>{content.text}</pre>}
      </div>
    </>
  );
}

function CodePlacePicker({ projectId, target }: Props) {
  const t = useText();
  const { direct, places } = useWorkspaceSelect(
    (data) => codePlaces(data, projectId, target.sessionId, t),
    samePlaces,
  );
  const [picked, setPicked] = useState("");
  const place = places.find((p) => p.value === picked) ?? places[0];
  const scope = direct ?? place;
  if (!scope)
    return <p>{t("No project is linked to this chat.", "이 대화에 연결된 프로젝트가 없어요.")}</p>;
  return (
    <>
      {!direct && place && (
        <Select
          required
          label={t("Where to view code", "코드를 볼 곳")}
          value={place.value}
          onValueChange={setPicked}
          options={places.map(({ value, label }) => ({ value, label }))}
        />
      )}
      <CodeBody
        key={place?.value ?? scope.projectId}
        projectId={scope.projectId}
        target={{
          ...target,
          sessionId: scope.sessionId,
          path: picked ? undefined : target.path,
        }}
      />
    </>
  );
}

export function RemoteCode({ projectId }: { projectId: string }) {
  const t = useText();
  const target = useCodeTarget();
  const [closed, setClosed] = useState(target.nonce);
  return (
    <Dialog
      open={closed !== target.nonce}
      onOpenChange={(open) => {
        if (!open) setClosed(target.nonce);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("View code", "코드 보기")}</DialogTitle>
        </DialogHeader>
        <CodePlacePicker key={target.nonce} projectId={projectId} target={target} />
      </DialogContent>
    </Dialog>
  );
}
