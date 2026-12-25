import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import type { ExternalSearch, ExternalSession } from "@/lib/ipc.generated";
import { PERSONAL, isTag } from "@/lib/orgs";
import { type Provider, providerName } from "@/lib/providers";
import { type Project, type Session, call, remoteWorkspace } from "@/lib/workspace";
import { workspaceStore } from "@/lib/workspace-store";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Item } from "./ui/rows";
import { Select } from "./ui/select";
import "./resume-session-picker.css";
type Source = "t2e" | Provider;
const LIST_FAILED = {
  en: "Could not load the chats to resume.",
  ko: "이어 갈 대화 목록을 불러오지 못했어요.",
};
const RESUME_FAILED = { en: "Could not resume the chat.", ko: "대화를 이어 가지 못했어요." };
export function ResumeSessionPicker({
  sessions,
  projects,
  org = PERSONAL,
  onOpen,
}: {
  sessions: Session[];
  projects: Project[];
  org?: string;
  onOpen: (s: Session) => void | Promise<void>;
}) {
  const t = useText();
  const [source, setSource] = useState<Source>("t2e");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState<ExternalSearch>({ sessions: [], cursor: null });
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState("");
  const [error, setError] = useState("");
  const [projectId, setProjectId] = useState("");
  const generation = useRef(0);
  const choices = projects.filter((p) => !p.assistant && (org === "all" || p.org === org));
  const scopedId = projectId || choices[0]?.id || "";
  const external = !(source === "t2e" || !scopedId);
  const asked = `${source}\n${search}\n${scopedId}`;
  const [askedFor, setAskedFor] = useState(asked);
  if (askedFor !== asked) {
    setAskedFor(asked);
    setPage({ sessions: [], cursor: null });
    setError("");
    setLoading(external);
  }
  useEffect(() => {
    const counter = generation;
    const version = ++counter.current;
    if (!external) return;
    const timer = setTimeout(() => {
      void call("search_external_sessions", {
        provider: source,
        search,
        cursor: null,
        projectId: scopedId,
      })
        .then((p) => {
          if (version === generation.current) setPage(p);
        })
        .catch((e) => {
          if (version === generation.current) setError(errorMessage(e, LIST_FAILED));
        })
        .finally(() => {
          if (version === generation.current) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      counter.current++;
    };
  }, [source, search, scopedId, external]);
  async function more() {
    const version = generation.current;
    setLoading(true);
    setError("");
    await attempt(
      async () => {
        const next = await call("search_external_sessions", {
          provider: source,
          search,
          cursor: page.cursor,
          projectId: scopedId,
        });
        if (version === generation.current)
          setPage((p) => ({
            sessions: [
              ...p.sessions,
              ...next.sessions.filter((s) => !p.sessions.some((old) => old.id === s.id)),
            ],
            cursor: next.cursor,
          }));
      },
      (e) => {
        if (version === generation.current) setError(errorMessage(e, LIST_FAILED));
      },
      () => {
        if (version === generation.current) setLoading(false);
      },
    );
  }
  async function open(row: ExternalSession) {
    setOpening(row.id);
    setError("");
    await attempt(
      async () => {
        const session = await call("import_external_session", {
          provider: row.provider,
          remoteId: row.id,
          org: isTag(org) ? org : PERSONAL,
          projectId: scopedId,
        });
        if (!remoteWorkspace) await workspaceStore.refresh();
        await onOpen(session);
      },
      (e) => {
        setError(errorMessage(e, RESUME_FAILED));
      },
      () => {
        setOpening("");
      },
    );
  }
  const rows = sessions
    .filter(
      (s) =>
        !s.archived &&
        s.kind !== "bot-chat" &&
        s.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <section className="resume-picker" aria-label={t("Search chats", "대화 검색")}>
      <fieldset
        data-block="div"
        className="resume-sources"
        aria-label={t("Chat source", "대화 출처")}
      >
        {(["t2e", "claude", "codex"] as const).map((v) => (
          <Button
            key={v}
            variant="ghost"
            disabled={!!opening}
            aria-pressed={source === v}
            onClick={() => setSource(v)}
          >
            {v === "t2e" ? t("T2E", "티투이") : providerName(v, true)}
          </Button>
        ))}
      </fieldset>
      <Input
        type="search"
        aria-label={t("Search session names", "세션 이름 검색")}
        placeholder={t("Search by session name", "세션 이름으로 검색")}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        disabled={!!opening}
      />
      {source !== "t2e" && (
        <>
          <p className="resume-help">
            {t(
              "Choose a chat that finished running in its original app. It continues in the same session and work folder.",
              "원래 앱에서 실행을 마친 대화를 선택해 주세요. 같은 세션과 작업 폴더에서 이어갑니다.",
            )}
          </p>
          {
            <Select
              label={t("Project", "프로젝트")}
              value={scopedId}
              onValueChange={setProjectId}
              options={choices.map((p) => ({ value: p.id, label: p.name }))}
            />
          }
          {!remoteWorkspace && (
            <Button
              disabled={!!opening || !scopedId}
              onClick={() =>
                void attempt(
                  async () => {
                    const id = await call("external_choose", { project: scopedId });
                    if (id) {
                      await workspaceStore.refresh();
                      const session = await call("import_external_session", {
                        projectId: scopedId,
                        remoteId: id,
                      });
                      await onOpen(session);
                    }
                  },
                  (e) => setError(errorMessage(e, RESUME_FAILED)),
                )
              }
            >
              {t("Connect a chat history file", "대화 기록 파일 연결")}
            </Button>
          )}
        </>
      )}
      <ErrorLine>{error}</ErrorLine>
      <div className="resume-results" aria-busy={loading}>
        {source === "t2e"
          ? rows.map((s) => (
              <Item
                type="button"
                className="resume-result"
                key={s.id}
                onClick={() => void onOpen(s)}
              >
                <strong>{s.title}</strong>
                <span>
                  {providerName(s.provider, true)} ·{" "}
                  {projects.find((p) => p.id === s.projectId)?.name || t("Today", "오늘")}
                </span>
                <small>{s.updatedAt ? formatDateTime(s.updatedAt) : ""}</small>
              </Item>
            ))
          : page.sessions.map((s) => (
              <Item
                type="button"
                className="resume-result"
                disabled={!!opening}
                key={s.id}
                onClick={() => void open(s)}
              >
                <strong>
                  {opening === s.id ? t("Loading chat…", "대화 불러오는 중…") : s.title}
                </strong>
                <span>{s.cwd}</span>
                <small>{s.updatedAt ? formatDateTime(s.updatedAt) : ""}</small>
              </Item>
            ))}
      </div>
      {loading && <output>{t("Finding chats…", "대화를 찾는 중…")}</output>}
      {!loading && !error && (source === "t2e" ? !rows.length : !page.sessions.length) && (
        <p className="resume-help">
          {remoteWorkspace && source !== "t2e" && !scopedId
            ? t("Connect a project on the Mac first.", "먼저 Mac에서 프로젝트를 연결해 주세요.")
            : t("No matching chats.", "일치하는 대화가 없어요.")}
        </p>
      )}
      {source !== "t2e" && page.cursor && (
        <Button variant="ghost" disabled={loading || !!opening} onClick={() => void more()}>
          {t("Show more", "더 보기")}
        </Button>
      )}
    </section>
  );
}
