import {
  type ChangedFile,
  type DiffMode,
  type FilePair,
  codeView,
  readDiffMode,
  saveDiffMode,
  useCodeTarget,
} from "@/lib/code-view";
import { errorMessage } from "@/lib/error-text";
import { RefreshCw } from "lucide-react";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { MenuButton } from "../ui/rows";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
import "./code-view.css";
const CodeEditor = lazy(() => import("./editor"));
type Tab = "changes" | "files";
type Changes = { base: string | null; files: ChangedFile[] };
const skippedText = {
  binary: "바이너리 파일이라 내용을 보여 주지 않아요.",
  "too-large": "파일이 너무 커서 보여 주지 않아요.",
};
export function CodeViewPanel({ projectId }: { projectId: string }) {
  const target = useCodeTarget();
  const where = useMemo(
    () => ({ sessionId: target.sessionId, projectId }),
    [target.sessionId, projectId],
  );
  const [tab, setTab] = useState<Tab>("changes");
  const [mode, setMode] = useState<DiffMode>(readDiffMode);
  const [whole, setWhole] = useState(false);
  const [changes, setChanges] = useState<Changes | null>(null);
  const [files, setFiles] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [path, setPath] = useState("");
  const [line, setLine] = useState<number>();
  const [pair, setPair] = useState<FilePair | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [appliedTarget, setAppliedTarget] = useState(-1);
  if (appliedTarget !== target.nonce) {
    setAppliedTarget(target.nonce);
    if (target.path) {
      setPath(target.path);
      setLine(target.line);
      setTab(target.tab || "files");
      setWhole(false);
    }
  }
  const [loadedFrom, setLoadedFrom] = useState({ where, version });
  if (loadedFrom.where !== where || loadedFrom.version !== version) {
    setLoadedFrom({ where, version });
    setError("");
    setFiles(null);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    let live = true;
    void codeView<Changes>(where, "changes")
      .then((v) => {
        if (live) {
          setChanges(v);
          setPath((p) => p || v.files[0]?.path || "");
        }
      })
      .catch((e) => {
        if (live) {
          setChanges({ base: null, files: [] });
          setError(errorMessage(e, "파일을 저장하지 못했어요."));
        }
      });
    return () => {
      live = false;
    };
  }, [where, version]);
  useEffect(() => {
    if (tab !== "files" || files) return;
    let live = true;
    void codeView<{ files: string[] }>(where, "files")
      .then((v) => {
        if (live) setFiles(v.files);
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
  const [pairFor, setPairFor] = useState({ where, path, asDiff, version });
  if (
    pairFor.where !== where ||
    pairFor.path !== path ||
    pairFor.asDiff !== asDiff ||
    pairFor.version !== version
  ) {
    setPairFor({ where, path, asDiff, version });
    setPair(null);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    if (!path) return;
    let live = true;
    void codeView<FilePair>(where, "file", { path, diff: asDiff })
      .then((v) => {
        if (live) setPair(v);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e, "파일을 불러오지 못했어요."));
      });
    return () => {
      live = false;
    };
  }, [where, path, asDiff, version]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (files || []).filter((f) => !q || f.toLowerCase().includes(q)).slice(0, 400);
  }, [files, query]);
  const pick = (p: string) => {
    setPath(p);
    setLine(undefined);
    setWhole(false);
  };
  const skipped = pair?.after.skipped || pair?.before?.skipped;
  return (
    <div className="code-view">
      <aside className="code-view-side">
        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
          <TabsList aria-label="보기">
            <TabsTrigger value="changes">
              Changes{changes ? ` ${changes.files.length}` : ""}
            </TabsTrigger>
            <TabsTrigger value="files">Files</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === "changes" ? (
          <>
            <p className="code-view-meta">
              base <code>{changes?.base || "HEAD"}</code>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="새로고침"
                onClick={() => setVersion((v) => v + 1)}
              >
                <RefreshCw />
              </Button>
            </p>
            {!changes ? (
              <output>불러오는 중…</output>
            ) : changes.files.length ? (
              <ul className="code-view-list">
                {changes.files.map((f) => (
                  <li key={f.path}>
                    <MenuButton
                      type="button"
                      aria-current={f.path === path || undefined}
                      title={f.path}
                      onClick={() => pick(f.path)}
                    >
                      <span className="code-view-name">{f.path.split("/").pop()}</span>
                      <small>
                        {f.status === "untracked" ? (
                          "new"
                        ) : f.status === "deleted" ? (
                          "deleted"
                        ) : (
                          <>
                            {!!f.added && <span className="code-view-add">+{f.added}</span>}{" "}
                            {!!f.deleted && <span className="code-view-del">−{f.deleted}</span>}
                          </>
                        )}
                      </small>
                    </MenuButton>
                  </li>
                ))}
              </ul>
            ) : (
              <p>바뀐 파일이 없어요.</p>
            )}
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
            {!files ? (
              <output>불러오는 중…</output>
            ) : (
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
          {tab === "changes" && changed && (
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
        {error && <p role="alert">{error}</p>}
        {!path ? null : !pair ? (
          <output>불러오는 중…</output>
        ) : skipped ? (
          <p>{skippedText[skipped]}</p>
        ) : (
          <Suspense fallback={<output>코드 화면 준비 중…</output>}>
            <CodeEditor
              path={path}
              after={pair.after.text || ""}
              before={asDiff ? pair.before?.text || "" : undefined}
              mode={mode}
              line={line}
            />
          </Suspense>
        )}
      </section>
    </div>
  );
}
