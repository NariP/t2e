import { useText } from "@/features/organizations/language";
import { codeView } from "@/lib/code-view";
import { errorMessage } from "@/lib/error-text";
import { pageSandbox } from "@/lib/html-preview";
import { nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { notifyMacOnly } from "../mac-only";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";

type Where = { sessionId?: string; projectId?: string };
type Keyed = { of: string; value: string };
const canOpen = nativeWorkspace && !remoteWorkspace;
const sandbox = pageSandbox(remoteWorkspace);

export function HtmlView({ sessionId, projectId, path }: Where & { path: string }) {
  const t = useText();
  const [narrow, setNarrow] = useState(false);
  const [turn, setTurn] = useState(0);
  const [link, setLink] = useState<Keyed | null>(null);
  const [failure, setFailure] = useState<Keyed | null>(null);
  useEffect(() => {
    let live = true;
    void codeView({ sessionId, projectId }, "page", { path })
      .then((page) => {
        if (live) setLink({ of: path, value: page.url });
      })
      .catch((e) => {
        if (live)
          setFailure({
            of: path,
            value: errorMessage(e, t("Couldn't open the page.", "화면을 열지 못했어요.")),
          });
      });
    return () => {
      live = false;
    };
  }, [sessionId, projectId, path, t]);
  const url = link?.of === path ? link.value : "";
  const error = failure?.of === path ? failure.value : "";
  function openInBrowser() {
    if (!canOpen) return notifyMacOnly(t("Open in browser", "브라우저에서 열기"));
    setFailure(null);
    void codeView({ sessionId, projectId }, "open", { path }).catch((e) =>
      setFailure({
        of: path,
        value: errorMessage(e, t("Couldn't open in the browser.", "브라우저에서 열지 못했어요.")),
      }),
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
        <Tabs value={narrow ? "phone" : "wide"} onValueChange={(v) => setNarrow(v === "phone")}>
          <TabsList aria-label={t("Page width", "화면 폭")}>
            <TabsTrigger value="wide">{t("Wide", "넓게")}</TabsTrigger>
            <TabsTrigger value="phone">{t("Phone width", "폰 폭")}</TabsTrigger>
          </TabsList>
        </Tabs>
        <span className="flex-1" />
        <Button variant="ghost" size="xs" disabled={!url} onClick={() => setTurn((n) => n + 1)}>
          {t("Refresh", "새로고침")}
        </Button>
        <Button variant="outline" size="xs" onClick={openInBrowser}>
          {t("Open in browser", "브라우저에서 열기")}
        </Button>
      </div>
      <ErrorLine>{error}</ErrorLine>
      {!url && !error && (
        <output className="p-3">{t("Opening the page…", "화면을 여는 중…")}</output>
      )}
      {url && (
        <div className="grid min-h-[320px] flex-1 justify-items-center overflow-auto bg-muted p-3">
          <iframe
            key={turn}
            className={`h-full min-h-[300px] rounded border border-border bg-background ${narrow ? "w-[390px] max-w-full" : "w-full"}`}
            title={path}
            sandbox={sandbox}
            src={url}
          />
        </div>
      )}
    </div>
  );
}
