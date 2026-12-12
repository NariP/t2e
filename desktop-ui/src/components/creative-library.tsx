import { attempt } from "@/lib/attempt";
import {
  perWorkspace,
  sameList,
  sameRows,
  useSyncedProjects,
  useWorkspacePart,
  useWorkspaceSelect,
} from "@/lib/bots";
import { type MediaItem, conversationMedia, uniqueMedia } from "@/lib/creative-media";
import { errorMessage } from "@/lib/error-text";
import { withKeys } from "@/lib/keys";
import { visibleIn } from "@/lib/orgs";
import { readRecords, watchRecords } from "@/lib/records";
import { useInterval } from "@/lib/use-event";
import { type Project, call } from "@/lib/workspace";
import { useWorkspaceDetails } from "@/lib/workspace-store";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { MediaPreviewButton } from "./media-preview";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
import { Select } from "./ui/select";

type Artifact = { path: string; name: string; kind: string; modified: number };
const completion = perWorkspace((data) =>
  data.sessions.map((s) => `${s.id}:${s.status}:${s.runId}`).join("|"),
);
const conversationOf = perWorkspace(conversationMedia);
export function CreativeLibrary({
  org,
  excludePaths = [],
}: { org: string; excludePaths?: string[] }) {
  const projects = useSyncedProjects();
  useWorkspaceDetails(
    useWorkspaceSelect(
      (data) =>
        data.sessions
          .filter((s) => data.projects.some((p) => p.id === s.projectId && visibleIn(p.org, org)))
          .map((s) => s.id),
      sameList,
    ),
  );
  const [registered, setRegistered] = useState<MediaItem[]>([]);
  const [files, setFiles] = useState<MediaItem[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [recordError, setRecordError] = useState("");
  const [source, setSource] = useState("all");
  const [kind, setKind] = useState("all");
  const [projectId, setProjectId] = useState("all");
  const [limit, setLimit] = useState(48);
  const [date, setDate] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const projectKey = JSON.stringify(
    projects
      .filter((p) => visibleIn(p.org, org))
      .map((p) => ({ id: p.id, name: p.name, org: p.org, path: p.path })),
  );
  const completionKey = useWorkspacePart(completion);
  const recordSeq = useRef(0);
  const [, setScanState] = useState({ key: "" });
  const scanSeq = useRef(0);
  const scanTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const loadRegistered = (targetKey: string) => {
    const seq = ++recordSeq.current;
    void readRecords<MediaItem[]>("creative-media", [])
      .then((rows) => {
        if (seq === recordSeq.current) {
          setRegistered(rows);
          setRecordError("");
        }
      })
      .catch((e) => {
        if (seq === recordSeq.current)
          setRecordError(errorMessage(e, "생성 기록을 불러오지 못했어요."));
      });
    return targetKey;
  };
  const syncRegistered = useEffectEvent((targetKey: string) => {
    loadRegistered(targetKey);
  });
  useEffect(() => {
    syncRegistered(completionKey);
    const stop = watchRecords("creative-media", () => syncRegistered(completionKey));
    return () => {
      recordSeq.current++;
      stop();
    };
  }, [completionKey]);
  const scanKey = [projectKey, date, completionKey].join("\n");
  const [seenScan, setSeenScan] = useState(scanKey);
  if (seenScan !== scanKey) {
    setSeenScan(scanKey);
    setFiles([]);
    setErrors([]);
  }
  const filterKey = [source, kind, projectId, org, date].join("\n");
  const [seenFilter, setSeenFilter] = useState(filterKey);
  if (seenFilter !== filterKey) {
    setSeenFilter(filterKey);
    setLimit(48);
  }
  function scheduleScan(
    targetProjectKey: string,
    targetDate: string,
    targetScanKey: string,
    reset = false,
  ) {
    if (!isTauri()) return;
    if (reset) {
      setFiles([]);
      setErrors([]);
    }
    clearTimeout(scanTimer.current);
    const seq = ++scanSeq.current;
    scanTimer.current = setTimeout(() => {
      void (async () => {
        if (seq !== scanSeq.current) return;
        setLoading(true);
        const list: Project[] = JSON.parse(targetProjectKey);
        const next: MediaItem[] = [];
        const failures: string[] = [];
        let cursor = 0;
        async function worker() {
          while (seq === scanSeq.current && cursor < list.length) {
            const p = list[cursor];
            cursor += 1;
            if (!p) continue;
            await attempt(
              async () => {
                const rows = await call<Artifact[]>("project_artifacts", {
                  projectId: p.id,
                  date: targetDate,
                });
                for (const row of rows)
                  if (["image", "video", "audio"].includes(row.kind))
                    next.push({
                      id: `${p.id}:${row.path}`,
                      path: row.path,
                      name: row.name,
                      kind: row.kind as MediaItem["kind"],
                      projectId: p.id,
                      org: p.org,
                      source: "프로젝트 파일",
                    });
              },
              (e) => {
                failures.push(`${p.name}: ${errorMessage(e, "파일 목록을 읽지 못했어요.")}`);
              },
            );
          }
        }
        await Promise.all([worker(), worker()]);
        if (seq === scanSeq.current) {
          setScanState({ key: targetScanKey });
          setFiles(next);
          setErrors(failures);
          setLoading(false);
        }
      })();
    }, 400);
  }
  const syncScan = useEffectEvent((pk: string, d: string, sk: string) => {
    scheduleScan(pk, d, sk);
  });
  useEffect(() => {
    syncScan(projectKey, date, scanKey);
    return () => {
      scanSeq.current++;
      clearTimeout(scanTimer.current);
    };
  }, [projectKey, date, scanKey]);
  const reload = () => {
    void loadRegistered(completionKey);
    scheduleScan(projectKey, date, scanKey, true);
  };
  useInterval(() => {
    if (!document.hidden) reload();
  }, 60000);
  const conversation = useWorkspaceSelect(conversationOf, sameRows);
  const rows = uniqueMedia([...registered, ...conversation, ...files]).filter(
    (item) =>
      visibleIn(item.org, org) &&
      projects.some((p) => p.id === item.projectId) &&
      (projectId === "all" || item.projectId === projectId) &&
      (kind === "all" || item.kind === kind) &&
      (source === "all" || item.source === source) &&
      !excludePaths.includes(item.path || ""),
  );
  return (
    <section className="creative-library" aria-label="대화와 프로젝트 소재">
      <div className="creative-library-heading">
        <h3>대화·프로젝트 소재</h3>
        <Button variant="ghost" onClick={reload}>
          새로고침
        </Button>
      </div>
      <div className="creative-library-filters">
        <Select
          label="프로젝트"
          value={projectId}
          onValueChange={setProjectId}
          options={[
            { value: "all", label: "모든 프로젝트" },
            ...JSON.parse(projectKey).map((p: { id: string; name: string; org: string }) => ({
              value: p.id,
              label: `${p.name} · ${p.org}`,
            })),
          ]}
        />
        <Select
          label="소재 종류"
          value={kind}
          onValueChange={setKind}
          options={[
            { value: "all", label: "모든 종류" },
            { value: "image", label: "이미지" },
            { value: "video", label: "영상" },
            { value: "audio", label: "음악" },
          ]}
        />
        <Select
          label="소재 출처"
          value={source}
          onValueChange={setSource}
          options={["all", "생성 결과", "대화에서 공유", "채팅 첨부", "프로젝트 파일"].map(
            (value) => ({ value, label: value === "all" ? "모든 출처" : value }),
          )}
        />
        <label>
          프로젝트 파일 날짜
          <DatePicker label="프로젝트 파일 날짜" value={date} onChange={setDate} />
        </label>
      </div>
      <p className="muted">
        대화에서 공유한 미디어와 첨부, 등록한 생성 결과를 함께 보여줘요. 프로젝트 파일은 선택한
        날짜의 파일이며, 다른 앱에서 만든 소재도 포함돼요.
      </p>
      {loading && <output>프로젝트 소재 확인 중…</output>}
      {recordError && <p role="alert">{recordError}</p>}
      {withKeys(errors, (e) => e).map(({ key, item: error }) => (
        <p role="alert" key={key}>
          {error}
        </p>
      ))}
      <div className="creative-results">
        {rows.slice(0, limit).map((item) => (
          <article className="tool-card" key={`${item.projectId}:${item.id}`}>
            <small>
              {item.source || "생성 결과"} · {item.org}
            </small>
            <strong>{item.name}</strong>
            {item.sessionTitle && <small>{item.sessionTitle}</small>}
            <MediaPreviewButton item={item}>
              {item.kind === "image" && item.url ? (
                <img src={item.url} alt={item.name} loading="lazy" />
              ) : (
                <span>{{ image: "이미지", video: "영상", audio: "음악" }[item.kind]} 미리보기</span>
              )}
            </MediaPreviewButton>
          </article>
        ))}
      </div>
      {rows.length > limit && (
        <Button variant="ghost" onClick={() => setLimit((n) => n + 48)}>
          더 보기 ({rows.length - limit})
        </Button>
      )}
      {!rows.length && !loading && <p className="muted">표시할 소재가 없어요.</p>}
    </section>
  );
}
