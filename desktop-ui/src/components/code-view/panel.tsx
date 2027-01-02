import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { useWorkspaceSelect } from "@/lib/bots";
import { type CodePlace, type CodeScope, codePlaces, samePlaces } from "@/lib/code-places";
import {
  type ChangedFile,
  type DiffMode,
  type FilePair,
  type FileList as Listing,
  codeView,
  readDiffMode,
  saveDiffMode,
  useCodeTarget,
} from "@/lib/code-view";
import { createViewCache } from "@/lib/code-view-cache";
import { errorMessage } from "@/lib/error-text";
import { RefreshCw } from "lucide-react";
import {
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../ui/button";
import { Select } from "../ui/select";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
import "./code-view.css";
import { ChangeList } from "./change-list";
import { FileList, PathText } from "./file-list";
import { BinaryFile, PlainFolderNote, TruncatedText } from "./file-notes";
import { HtmlView } from "./html-view";
import { MarkdownView } from "./markdown-view";
import { PageToggle, usePageView } from "./page-toggle";
const loadEditor = () => import("./editor");
const CodeEditor = lazy(loadEditor);
type Tab = "changes" | "files";
type Changes = {
  base: string | null;
  from?: string | null;
  files: ChangedFile[];
  git?: boolean;
  first?: FilePair;
};
const keptViews = createViewCache<Changes, FilePair>();
const skippedText = (t: Text) => ({
  binary: t(
    "Binary file, so its content isn't shown.",
    "바이너리 파일이라 내용을 보여 주지 않아요.",
  ),
  "too-large": t("The file is too large to show.", "파일이 너무 커서 보여 주지 않아요."),
});
export function CodeViewPanel({ projectId }: { projectId: string }) {
  const t = useText();
  const { sessionId } = useCodeTarget();
  const { direct, places } = useWorkspaceSelect(
    (data) => codePlaces(data, projectId, sessionId, t),
    samePlaces,
  );
  const [picked, setPicked] = useState({ from: "", value: "" });
  const from = `${projectId}\n${sessionId ?? ""}`;
  const chosen = picked.from === from ? picked.value : "";
  const place = places.find((p) => p.value === chosen) ?? places[0];
  const scope = direct ?? place;
  if (!scope)
    return (
      <p className="code-view-empty">
        {t("No project is linked to this chat.", "이 대화에 연결된 프로젝트가 없어요.")}
      </p>
    );
  return (
    <CodeBrowser
      key={place ? `${from}\n${place.value}` : projectId}
      scope={scope}
      startFresh={!!chosen}
      picker={
        place && (
          <PlacePicker
            places={places}
            value={place.value}
            onChange={(value) => setPicked({ from, value })}
          />
        )
      }
    />
  );
}

function PlacePicker({
  places,
  value,
  onChange,
}: { places: CodePlace[]; value: string; onChange: (value: string) => void }) {
  const t = useText();
  return (
    <Select
      compact
      required
      label={t("Where to view code", "코드를 볼 곳")}
      value={value}
      onValueChange={onChange}
      options={places.map(({ value, label }) => ({ value, label }))}
    />
  );
}

function CodeBrowser({
  scope,
  startFresh,
  picker,
}: { scope: CodeScope; startFresh: boolean; picker?: ReactNode }) {
  const t = useText();
  const target = useCodeTarget();
  const { sessionId, projectId } = scope;
  const where = useMemo(() => ({ sessionId, projectId }), [sessionId, projectId]);
  const place = `${sessionId ?? ""}\n${projectId ?? ""}`;
  const [kept] = useState(() => keptViews.read(place));
  const [chosenTab, setTab] = useState<Tab>("changes");
  const [mode, setMode] = useState<DiffMode>(readDiffMode);
  const [whole, setWhole] = useState(false);
  const [changes, setChanges] = useState<Changes | null>(kept?.changes ?? null);
  const [listing, setFiles] = useState<Listing | null>(null);
  const files = listing?.files ?? null;
  const plain = changes?.git === false;
  const tab: Tab = plain ? "files" : chosenTab;
  const [query, setQuery] = useState("");
  const [path, setPath] = useState(kept?.path ?? "");
  const [line, setLine] = useState<number>();
  const page = usePageView(path, line);
  const [pair, setPair] = useState<FilePair | null>(kept?.pair ?? null);
  const first = useRef<FilePair | null>(null);
  const from = useRef(kept?.changes.from);
  const shownPath = useRef(path);
  useEffect(() => {
    shownPath.current = path;
  }, [path]);
  useEffect(() => {
    void loadEditor();
  }, []);
  const [error, setError] = useState("");
  const changesSeq = useRef(0);
  const pairSeq = useRef(0);
  const [appliedTarget, setAppliedTarget] = useState(startFresh ? target.nonce : -1);
  if (appliedTarget !== target.nonce) {
    setAppliedTarget(target.nonce);
    if (target.path) {
      setPath(target.path);
      setLine(target.line);
      setTab(target.tab || "files");
      setWhole(false);
    }
  }
  const [loadedFrom, setLoadedFrom] = useState(where);
  if (loadedFrom !== where) {
    setLoadedFrom(where);
    setError("");
    setFiles(null);
    setChanges(null);
  }
  const loadChanges = useCallback(async () => {
    const seq = ++changesSeq.current;
    await codeView(where, "changes", shownPath.current ? {} : { first: true })
      .then((v) => {
        if (seq === changesSeq.current) {
          first.current = shownPath.current ? null : (v.first ?? null);
          from.current = v.from;
          setChanges(v);
          setPath((p) => p || v.files[0]?.path || "");
        }
      })
      .catch((e) => {
        if (seq === changesSeq.current) {
          setChanges(null);
          setError(
            errorMessage(e, t("Couldn't load changed files.", "바뀐 파일을 불러오지 못했어요.")),
          );
        }
      });
  }, [where, t]);
  useEffect(() => {
    void loadChanges();
    return () => {
      changesSeq.current++;
    };
  }, [loadChanges]);
  useEffect(() => {
    if (tab !== "files" || files) return;
    let live = true;
    void codeView(where, "files")
      .then((v) => {
        if (live) setFiles(v);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e, t("Couldn't load files.", "파일을 불러오지 못했어요.")));
      });
    return () => {
      live = false;
    };
  }, [tab, files, where, t]);
  const changed = changes?.files.find((f) => f.path === path);
  const asDiff = tab === "changes" && !!changed && !whole;
  const [pairFor, setPairFor] = useState({ where, path, asDiff });
  if (pairFor.where !== where || pairFor.path !== path || pairFor.asDiff !== asDiff) {
    setPairFor({ where, path, asDiff });
    setPair(null);
  }
  const loadPair = useCallback(async () => {
    if (!path) return;
    const seq = ++pairSeq.current;
    const ready = first.current;
    first.current = null;
    if (ready && asDiff && ready.path === path) {
      setPair(ready);
      return;
    }
    await codeView(where, "file", { path, diff: asDiff, from: from.current ?? undefined })
      .then((v) => {
        if (seq === pairSeq.current) setPair(v);
      })
      .catch((e) => {
        if (seq === pairSeq.current)
          setError(
            (shown) =>
              shown || errorMessage(e, t("Couldn't load the file.", "파일을 불러오지 못했어요.")),
          );
      });
  }, [where, path, asDiff, t]);
  useEffect(() => {
    void loadPair();
    return () => {
      pairSeq.current++;
    };
  }, [loadPair]);
  useEffect(() => {
    const isDiff = !!pair && "before" in pair && pair.path === path;
    if (changes?.git) keptViews.write(place, { changes, path, pair: isDiff ? pair : null });
  }, [place, changes, path, pair]);
  function refresh() {
    setError("");
    setFiles(null);
    setPair(null);
    void loadChanges();
    void loadPair();
  }
  const pick = useCallback((p: string, at?: number) => {
    setError("");
    setPath(p);
    setLine(at);
    setWhole(false);
  }, []);
  const openFile = useCallback(
    (file: { path: string; line?: number }) => pick(file.path, file.line),
    [pick],
  );
  function renderEditor() {
    if (!path) return null;
    if (page.drawn === "html")
      return <HtmlView sessionId={sessionId} projectId={projectId} path={path} />;
    if (!pair) return error ? null : <output>{t("Loading…", "불러오는 중…")}</output>;
    const after = pair.after;
    const before = "before" in pair ? pair.before : undefined;
    const beforeText = before && "text" in before ? before.text : "";
    if ("skipped" in after && after.skipped === "binary")
      return <BinaryFile where={where} path={path} />;
    const skipped =
      ("skipped" in after && after.skipped) || (before && "skipped" in before && before.skipped);
    if (skipped) return <p>{skippedText(t)[skipped === "binary" ? "binary" : "too-large"]}</p>;
    const text = "text" in after ? after.text : "";
    const cut = "truncated" in after && after.truncated && <TruncatedText />;
    if (page.drawn)
      return (
        <>
          {cut}
          <MarkdownView
            sessionId={sessionId}
            projectId={projectId}
            path={path}
            text={text}
            onFile={openFile}
          />
        </>
      );
    return (
      <Suspense fallback={<output>{t("Preparing the code view…", "코드 화면 준비 중…")}</output>}>
        {cut}
        <CodeEditor
          path={path}
          after={text}
          before={asDiff ? beforeText : undefined}
          mode={mode}
          line={line}
        />
      </Suspense>
    );
  }
  return (
    <div className="code-view">
      <aside className="code-view-side *:flex-none [&>p]:px-1.5">
        {picker}
        {plain ? (
          <PlainFolderNote />
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
            <TabsList aria-label={t("View", "보기")}>
              <TabsTrigger value="changes">
                {"Changes" as const}
                {changes ? ` ${changes.files.length}` : ""}
              </TabsTrigger>
              <TabsTrigger value="files">{"Files" as const}</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        {tab === "changes" ? (
          <>
            <p className="code-view-meta">
              {"base" as const} <code>{changes?.base || "HEAD"}</code>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("Refresh", "새로고침")}
                onClick={refresh}
              >
                <RefreshCw />
              </Button>
            </p>
            <ChangeList changes={changes} failed={!!error} path={path} pick={pick} />
          </>
        ) : (
          <FileList
            listing={listing}
            failed={!!error}
            path={path}
            query={query}
            onQuery={setQuery}
            pick={pick}
          />
        )}
      </aside>
      <section className="code-view-main">
        <header className="code-view-head">
          <strong title={path}>
            <PathText path={path || t("Choose a file", "파일을 골라 주세요")} />
          </strong>
          {page.kind && (
            <PageToggle
              kind={page.kind}
              mode={page.mode}
              onChange={(mode) => {
                setLine(undefined);
                page.choose(mode);
              }}
            />
          )}
          {tab === "changes" && changed && !page.drawn && (
            <>
              {!whole && (
                <Tabs
                  value={mode}
                  onValueChange={(v) => {
                    const m = v as typeof mode;
                    setMode(m);
                    saveDiffMode(m);
                  }}
                >
                  <TabsList aria-label={t("Diff layout", "diff 모양")}>
                    {(["unified", "split"] as const).map((m) => (
                      <TabsTrigger key={m} value={m}>
                        {m}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              )}
              <Button
                variant="outline"
                size="xs"
                aria-pressed={whole}
                onClick={() => setWhole((w) => !w)}
              >
                {whole ? "diff" : t("Whole file", "전체 파일")}
              </Button>
            </>
          )}
        </header>
        <ErrorLine>{error}</ErrorLine>
        {renderEditor()}
      </section>
    </div>
  );
}
