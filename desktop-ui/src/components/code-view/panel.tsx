import { ErrorLine } from "@/components/ui/error-line";
import { useWorkspaceSelect } from "@/lib/bots";
import { type CodePlace, type CodeScope, codePlaces, samePlaces } from "@/lib/code-places";
import {
  type ChangedFile,
  type DiffMode,
  type FileList,
  type FilePair,
  type HtmlMode,
  codeView,
  readDiffMode,
  readHtmlMode,
  saveDiffMode,
  saveHtmlMode,
  useCodeTarget,
} from "@/lib/code-view";
import { createViewCache } from "@/lib/code-view-cache";
import { errorMessage } from "@/lib/error-text";
import { isHtmlPath } from "@/lib/html-preview";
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
import { Input } from "../ui/input";
import { MenuButton } from "../ui/rows";
import { Select } from "../ui/select";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
import "./code-view.css";
import { ChangeList } from "./change-list";
import { BinaryFile, PlainFolderNote, TruncatedList, TruncatedText } from "./file-notes";
import { HtmlView } from "./html-view";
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
const skippedText = {
  binary: "바이너리 파일이라 내용을 보여 주지 않아요.",
  "too-large": "파일이 너무 커서 보여 주지 않아요.",
};
export function CodeViewPanel({ projectId }: { projectId: string }) {
  const { sessionId } = useCodeTarget();
  const { direct, places } = useWorkspaceSelect(
    (data) => codePlaces(data, projectId, sessionId),
    samePlaces,
  );
  const [picked, setPicked] = useState({ from: "", value: "" });
  const from = `${projectId}\n${sessionId ?? ""}`;
  const chosen = picked.from === from ? picked.value : "";
  const place = places.find((p) => p.value === chosen) ?? places[0];
  const scope = direct ?? place;
  if (!scope) return <p className="code-view-empty">이 대화에 연결된 프로젝트가 없어요.</p>;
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
  return (
    <Select
      compact
      required
      label="코드를 볼 곳"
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
  const target = useCodeTarget();
  const { sessionId, projectId } = scope;
  const where = useMemo(() => ({ sessionId, projectId }), [sessionId, projectId]);
  const place = `${sessionId ?? ""}\n${projectId ?? ""}`;
  const [kept] = useState(() => keptViews.read(place));
  const [chosenTab, setTab] = useState<Tab>("changes");
  const [mode, setMode] = useState<DiffMode>(readDiffMode);
  const [htmlMode, setHtmlMode] = useState<HtmlMode>(readHtmlMode);
  const [whole, setWhole] = useState(false);
  const [changes, setChanges] = useState<Changes | null>(kept?.changes ?? null);
  const [listing, setFiles] = useState<FileList | null>(null);
  const files = listing?.files ?? null;
  const plain = changes?.git === false;
  const tab: Tab = plain ? "files" : chosenTab;
  const [query, setQuery] = useState("");
  const [path, setPath] = useState(kept?.path ?? "");
  const [line, setLine] = useState<number>();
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
          setError(errorMessage(e, "바뀐 파일을 불러오지 못했어요."));
        }
      });
  }, [where]);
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
        if (live) setError(errorMessage(e, "파일을 불러오지 못했어요."));
      });
    return () => {
      live = false;
    };
  }, [tab, files, where]);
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
          setError((shown) => shown || errorMessage(e, "파일을 불러오지 못했어요."));
      });
  }, [where, path, asDiff]);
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
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (files || []).filter((f) => !q || f.toLowerCase().includes(q)).slice(0, 400);
  }, [files, query]);
  const pick = (p: string) => {
    setError("");
    setPath(p);
    setLine(undefined);
    setWhole(false);
  };
  const isPage = isHtmlPath(path);
  const showsPage = isPage && htmlMode === "page";
  function renderEditor() {
    if (!path) return null;
    if (showsPage) return <HtmlView sessionId={sessionId} projectId={projectId} path={path} />;
    if (!pair) return error ? null : <output>불러오는 중…</output>;
    const after = pair.after;
    const before = "before" in pair ? pair.before : undefined;
    const beforeText = before && "text" in before ? before.text : "";
    if ("skipped" in after && after.skipped === "binary")
      return <BinaryFile where={where} path={path} />;
    const skipped =
      ("skipped" in after && after.skipped) || (before && "skipped" in before && before.skipped);
    if (skipped)
      return <p>{skipped === "binary" ? skippedText.binary : skippedText["too-large"]}</p>;
    return (
      <Suspense fallback={<output>코드 화면 준비 중…</output>}>
        {"truncated" in after && after.truncated && <TruncatedText />}
        <CodeEditor
          path={path}
          after={"text" in after ? after.text : ""}
          before={asDiff ? beforeText : undefined}
          mode={mode}
          line={line}
        />
      </Suspense>
    );
  }
  return (
    <div className="code-view">
      <aside className="code-view-side">
        {picker}
        {plain ? (
          <PlainFolderNote />
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
            <TabsList aria-label="보기">
              <TabsTrigger value="changes">
                Changes{changes ? ` ${changes.files.length}` : ""}
              </TabsTrigger>
              <TabsTrigger value="files">Files</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        {tab === "changes" ? (
          <>
            <p className="code-view-meta">
              base <code>{changes?.base || "HEAD"}</code>
              <Button variant="ghost" size="icon-xs" aria-label="새로고침" onClick={refresh}>
                <RefreshCw />
              </Button>
            </p>
            <ChangeList changes={changes} failed={!!error} path={path} pick={pick} />
          </>
        ) : (
          <>
            <Input
              size="sm"
              className="code-view-filter"
              aria-label="파일 찾기"
              placeholder="파일 찾기"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {!files && !error && <output>불러오는 중…</output>}
            {files && (
              <ul className="code-view-list">
                {shown.map((f) => (
                  <li key={f}>
                    <MenuButton
                      type="button"
                      aria-current={f === path || undefined}
                      title={f}
                      onClick={() => pick(f)}
                    >
                      <span className="code-view-name">{f}</span>
                    </MenuButton>
                  </li>
                ))}
              </ul>
            )}
            {listing?.truncated && <TruncatedList shown={files?.length ?? 0} />}
            {files && files.length > shown.length && !query && (
              <p className="code-view-meta">
                {files.length}개 중 {shown.length}개. 이름으로 찾아 주세요.
              </p>
            )}
          </>
        )}
      </aside>
      <section className="code-view-main">
        <header className="code-view-head">
          <strong title={path}>{path || "파일을 골라 주세요"}</strong>
          {isPage && (
            <Tabs
              value={htmlMode}
              onValueChange={(v) => {
                const next = v as HtmlMode;
                setHtmlMode(next);
                saveHtmlMode(next);
              }}
            >
              <TabsList aria-label="HTML 보기">
                <TabsTrigger value="code">코드</TabsTrigger>
                <TabsTrigger value="page">화면</TabsTrigger>
              </TabsList>
            </Tabs>
          )}
          {tab === "changes" && changed && !showsPage && (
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
                  <TabsList aria-label="diff 모양">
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
                {whole ? "diff" : "전체 파일"}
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
