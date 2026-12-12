import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { PROVIDERS, type Provider, providerName } from "@/lib/providers";
import { useWorkspaceProjects } from "@/lib/use-workspace";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentMark } from "./agent-mark";
import { Button } from "./ui/button";
import { Input, Textarea } from "./ui/input";
import { Item } from "./ui/rows";
import { Select } from "./ui/select";
type Skill = {
  path: string;
  name: string;
  scope: string;
  enabled: boolean;
  editable: boolean;
  content: string;
  revision: string;
};
function emptySkillMessage(needsProject: boolean, query: string) {
  if (needsProject) return "프로젝트를 선택해 주세요.";
  return query ? "검색 결과가 없어요." : "표시할 스킬이 없어요.";
}
export function SkillManager({ org }: { org: string }) {
  const { projects } = useWorkspaceProjects(org);
  const [provider, setProvider] = useState("claude");
  const [projectId, setProject] = useState("");
  const [scope, setScope] = useState("global");
  const [skills, setSkills] = useState<Skill[]>([]);
  const [selected, setSelected] = useState<Skill | null>(null);
  const [content, setContent] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(nativeWorkspace);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const seqRef = useRef(0);
  const searchTerm = query.toLowerCase();
  const filtered = skills.filter(
    (skill) => skill.scope === scope && skill.name.toLowerCase().includes(searchTerm),
  );
  const validProject = projects.some((p) => p.id === projectId) ? projectId : "";
  const needsProject = scope === "project" && !validProject;
  const loadKey = `${provider}\n${validProject}`;
  const [seenLoad, setSeenLoad] = useState(loadKey);
  if (seenLoad !== loadKey) {
    setSeenLoad(loadKey);
    setSelected(null);
    setCreating(false);
    setSkills([]);
    setError("");
    if (nativeWorkspace) setBusy(true);
  }
  const loadSkills = useCallback(
    async (reset = false) => {
      if (!nativeWorkspace) return;
      const seq = ++seqRef.current;
      if (reset) {
        setSelected(null);
        setCreating(false);
        setSkills([]);
        setError("");
        setBusy(true);
      }
      await call<Skill[]>("list_skills", { provider, projectId: validProject || null })
        .then((s) => {
          if (seq === seqRef.current) setSkills(s);
        })
        .catch((e) => {
          if (seq === seqRef.current) setError(errorMessage(e, "스킬 목록을 불러오지 못했어요."));
        })
        .finally(() => {
          if (seq === seqRef.current) setBusy(false);
        });
    },
    [provider, validProject],
  );
  useEffect(() => {
    void loadSkills();
    return () => {
      seqRef.current++;
    };
  }, [loadSkills]);
  async function save(enabled: boolean) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        if (creating)
          await call("create_skill", {
            provider,
            projectId: validProject || null,
            scope,
            name,
            content,
          });
        else if (selected)
          await call("save_skill", {
            provider,
            projectId: validProject || null,
            path: selected.path,
            scope: selected.scope,
            revision: selected.revision,
            previousEnabled: selected.enabled,
            content,
            enabled,
          });
        void loadSkills(true);
      },
      (e) => {
        setError(errorMessage(e, "스킬을 바꾸지 못했어요."));
        setBusy(false);
      },
    );
  }
  return (
    <div className="tool-pane skills-page">
      <h2>스킬 관리</h2>
      <p>
        전역 스킬은 해당 실행기의 모든 프로젝트에 적용됩니다. 프로젝트 스킬은 선택한 폴더에만
        적용돼요.
      </p>
      <div className="tool-controls skill-filters">
        <Select
          label="스킬 실행기"
          value={provider}
          onValueChange={setProvider}
          options={PROVIDERS.map((value) => ({
            value,
            label: providerName(value, true),
            icon: <AgentMark provider={value as Provider} />,
          }))}
        />
        <Select
          label="스킬 범위"
          value={scope}
          onValueChange={setScope}
          options={[
            { value: "global", label: "전역" },
            { value: "project", label: "프로젝트" },
          ]}
        />
        {scope === "project" && (
          <Select
            label="스킬 프로젝트"
            value={validProject}
            onValueChange={setProject}
            options={[
              { value: "", label: "프로젝트 선택" },
              ...projects.map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
        )}
        <Input
          aria-label="스킬 검색"
          placeholder="스킬 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button
          variant="outline"
          disabled={!nativeWorkspace || busy || (scope === "project" && !validProject)}
          onClick={() => {
            setCreating(true);
            setSelected(null);
            setName("");
            setContent(
              "---\nname: my-skill\ndescription: 스킬 설명\n---\n\n스킬 지침을 작성하세요.",
            );
          }}
        >
          추가
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void loadSkills(true)}>
          새로고침
        </Button>
      </div>
      {!nativeWorkspace && <p>Mac 앱에서 설치된 스킬을 관리할 수 있어요.</p>}
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      {busy && <output>처리 중…</output>}
      {selected || creating ? (
        <section className="skill-editor">
          <Button
            variant="ghost"
            onClick={() => {
              setSelected(null);
              setCreating(false);
            }}
          >
            목록으로
          </Button>
          <h3>{selected?.name || "새 스킬"}</h3>
          {creating && (
            <Input
              aria-label="스킬 이름"
              placeholder="my-skill"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setContent((c) => c.replace(/^name:.*$/m, `name: ${e.target.value}`));
              }}
            />
          )}
          <Textarea
            aria-label="스킬 지침"
            value={content}
            readOnly={!creating && !selected?.editable}
            onChange={(e) => setContent(e.target.value)}
          />
          {selected && !selected.editable && (
            <p>플러그인 또는 연결된 스킬은 원본에서 관리합니다.</p>
          )}
          <div className="tool-controls">
            <Button
              disabled={busy || (!creating && !selected?.editable)}
              onClick={() => void save(selected?.enabled ?? true)}
            >
              저장
            </Button>
            {selected?.editable && (
              <Button
                variant="outline"
                disabled={busy || content !== selected.content}
                onClick={() => void save(!selected.enabled)}
              >
                {selected.enabled ? "비활성화" : "활성화"}
              </Button>
            )}
          </div>
          <small>변경 사항은 다음 실행부터 적용됩니다.</small>
        </section>
      ) : (
        <div className="skill-list">
          {!busy && !filtered.length && (
            <p className="utility-empty">{emptySkillMessage(needsProject, query)}</p>
          )}
          {filtered.map((s) => (
            <Item
              size="sm"
              key={s.path}
              onClick={() => {
                setBusy(true);
                setError("");
                void call<{ content: string; revision: string }>("read_skill", {
                  provider,
                  projectId: validProject || null,
                  scope: s.scope,
                  path: s.path,
                })
                  .then((doc) => {
                    setSelected({ ...s, ...doc });
                    setContent(doc.content);
                  })
                  .catch((e) => setError(errorMessage(e, "스킬을 바꾸지 못했어요.")))
                  .finally(() => setBusy(false));
              }}
            >
              <strong>{s.name}</strong>
              <span>
                {s.enabled ? "활성" : "비활성"}
                {!s.editable ? " · 읽기 전용" : ""}
              </span>
            </Item>
          ))}
        </div>
      )}
    </div>
  );
}
type Catalog = {
  commands: { name: string; description: string; insert: string; enabled: boolean }[];
  servers: { name: string; status: string; tools: { name: string; description: string }[] }[];
  agents: { name: string; description: string }[];
  note: string;
};
export function EngineTools({
  provider,
  projectId,
  onInsert,
}: { provider: string; projectId: string; onInsert: (value: string) => void }) {
  const [opened, setOpened] = useState(false);
  const [data, setData] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const loadKey = `${opened}\n${provider}\n${projectId}`;
  const [seenLoad, setSeenLoad] = useState(loadKey);
  if (seenLoad !== loadKey) {
    setSeenLoad(loadKey);
    setData(null);
    setError("");
    if (opened) setBusy(true);
  }
  useEffect(() => {
    if (!opened) return;
    let live = true;
    void call<Catalog>("engine_capabilities", { provider, projectId })
      .then((d) => {
        if (live) setData(d);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e, "스킬 목록을 불러오지 못했어요."));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [opened, provider, projectId]);
  return (
    <div className="engine-tools">
      <Button type="button" variant="ghost" onClick={() => setOpened((v) => !v)}>
        도구·스킬
      </Button>
      {opened && (
        <div className="engine-tools-menu">
          <header>
            <strong>이 프로젝트에서 사용 가능</strong>
            <Button type="button" variant="ghost" onClick={() => setOpened(false)}>
              닫기
            </Button>
          </header>
          <Input
            aria-label="사용할 명령 검색"
            placeholder="스킬·명령 검색"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {busy && <p>실행기에서 확인 중…</p>}
          {error && <p role="alert">{error}</p>}
          {data?.commands
            .filter((c) => c.name.toLowerCase().includes(search.toLowerCase()))
            .map((c) => (
              <Item
                size="sm"
                type="button"
                className="command-option"
                disabled={!c.enabled}
                key={c.insert}
                onClick={() => {
                  onInsert(c.insert);
                  setOpened(false);
                }}
              >
                <strong>{c.insert}</strong>
                <span>{c.description}</span>
              </Item>
            ))}
          {data?.servers.map((s) => (
            <details key={s.name}>
              <summary>
                {s.name} · {s.status} · 도구 {s.tools.length}
              </summary>
              {s.tools.map((t) => (
                <p key={t.name}>
                  {t.name} — {t.description}
                </p>
              ))}
            </details>
          ))}
          {data?.agents.map((a) => (
            <p key={a.name}>에이전트 · {a.name}</p>
          ))}
          {data && <small>{data.note}</small>}
        </div>
      )}
    </div>
  );
}
