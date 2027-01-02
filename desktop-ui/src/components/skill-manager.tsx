import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import type { listSkills } from "@/lib/host-skills";
import type { SkillDocument } from "@/lib/ipc.generated";
import { PROVIDERS, type Provider, providerName } from "@/lib/providers";
import { useWorkspaceProjects } from "@/lib/use-workspace";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentMark } from "./agent-mark";
import { SkillImprovementsSection } from "./skill-improvements-section";
import { Button } from "./ui/button";
import { Input, Textarea } from "./ui/input";
import { Item } from "./ui/rows";
import { Select } from "./ui/select";
type Skill = Awaited<ReturnType<typeof listSkills>>[number];
type OpenSkill = Skill & SkillDocument;
function emptySkillMessage(t: Text, needsProject: boolean, query: string) {
  if (needsProject) return t("Choose a project.", "프로젝트를 선택해 주세요.");
  return query
    ? t("No results.", "검색 결과가 없어요.")
    : t("No skills to show.", "표시할 스킬이 없어요.");
}
const failedSkill = { en: "Could not change the skill.", ko: "스킬을 바꾸지 못했어요." };
export function SkillManager({ org }: { org: string }) {
  const t = useText();
  const { projects } = useWorkspaceProjects(org);
  const [provider, setProvider] = useState("claude");
  const [projectId, setProject] = useState("");
  const [scope, setScope] = useState("global");
  const [skills, setSkills] = useState<Skill[]>([]);
  const [selected, setSelected] = useState<OpenSkill | null>(null);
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
      await call("list_skills", { provider, projectId: validProject || null })
        .then((s) => {
          if (seq === seqRef.current) setSkills(s);
        })
        .catch((e) => {
          if (seq === seqRef.current)
            setError(
              errorMessage(e, {
                en: "Could not load skills.",
                ko: "스킬 목록을 불러오지 못했어요.",
              }),
            );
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
        setError(errorMessage(e, failedSkill));
        setBusy(false);
      },
    );
  }
  return (
    <div className="tool-pane skills-page">
      <h2>{t("Manage skills", "스킬 관리")}</h2>
      <p>
        {t(
          "Global skills apply to every project of that runner. Project skills apply only to the chosen folder.",
          "전역 스킬은 해당 실행기의 모든 프로젝트에 적용됩니다. 프로젝트 스킬은 선택한 폴더에만 적용돼요.",
        )}
      </p>
      <SkillImprovementsSection key={org} org={org} onChanged={() => void loadSkills(true)} />
      <div className="tool-controls skill-filters">
        <Select
          label={t("Skill runner", "스킬 실행기")}
          value={provider}
          onValueChange={setProvider}
          options={PROVIDERS.map((value) => ({
            value,
            label: providerName(value, true),
            icon: <AgentMark provider={value as Provider} />,
          }))}
        />
        <Select
          label={t("Skill scope", "스킬 범위")}
          value={scope}
          onValueChange={setScope}
          options={[
            { value: "global", label: t("Global", "전역") },
            { value: "project", label: t("Project", "프로젝트") },
          ]}
        />
        {scope === "project" && (
          <Select
            label={t("Skill project", "스킬 프로젝트")}
            value={validProject}
            onValueChange={setProject}
            options={[
              { value: "", label: t("Choose project", "프로젝트 선택") },
              ...projects.map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
        )}
        <Input
          aria-label={t("Search skills", "스킬 검색")}
          placeholder={t("Search skills", "스킬 검색")}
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
              t(
                "---\nname: my-skill\ndescription: Skill description\n---\n\nWrite the skill instructions.",
                "---\nname: my-skill\ndescription: 스킬 설명\n---\n\n스킬 지침을 작성하세요.",
              ),
            );
          }}
        >
          {t("Add", "추가")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void loadSkills(true)}>
          {t("Refresh", "새로고침")}
        </Button>
      </div>
      {!nativeWorkspace && (
        <p>
          {t(
            "Installed skills can be managed in the Mac app.",
            "Mac 앱에서 설치된 스킬을 관리할 수 있어요.",
          )}
        </p>
      )}
      <ErrorLine>{error}</ErrorLine>
      {busy && <output>{t("Working…", "처리 중…")}</output>}
      {selected || creating ? (
        <section className="skill-editor">
          <Button
            variant="ghost"
            onClick={() => {
              setSelected(null);
              setCreating(false);
            }}
          >
            {t("Back to list", "목록으로")}
          </Button>
          <h3>{selected?.name || t("New skill", "새 스킬")}</h3>
          {creating && (
            <Input
              aria-label={t("Skill name", "스킬 이름")}
              placeholder={"my-skill" as const}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setContent((c) => c.replace(/^name:.*$/m, `name: ${e.target.value}`));
              }}
            />
          )}
          <Textarea
            aria-label={t("Skill instructions", "스킬 지침")}
            value={content}
            readOnly={!creating && !selected?.editable}
            onChange={(e) => setContent(e.target.value)}
          />
          {selected && !selected.editable && (
            <p>
              {t(
                "Plugin or linked skills are managed at their source.",
                "플러그인 또는 연결된 스킬은 원본에서 관리합니다.",
              )}
            </p>
          )}
          <div className="tool-controls">
            <Button
              disabled={busy || (!creating && !selected?.editable)}
              onClick={() => void save(selected?.enabled ?? true)}
            >
              {t("Save", "저장")}
            </Button>
            {selected?.editable && (
              <Button
                variant="outline"
                disabled={busy || content !== selected.content}
                onClick={() => void save(!selected.enabled)}
              >
                {selected.enabled ? t("Disable", "비활성화") : t("Enable", "활성화")}
              </Button>
            )}
          </div>
          <small>
            {t("Changes apply from the next run.", "변경 사항은 다음 실행부터 적용됩니다.")}
          </small>
        </section>
      ) : (
        <div className="skill-list">
          {!busy && !filtered.length && (
            <p className="utility-empty">{emptySkillMessage(t, needsProject, query)}</p>
          )}
          {filtered.map((s) => (
            <Item
              size="sm"
              key={s.path}
              onClick={() => {
                setBusy(true);
                setError("");
                void call("read_skill", {
                  provider,
                  projectId: validProject || null,
                  scope: s.scope,
                  path: s.path,
                })
                  .then((doc) => {
                    setSelected({ ...s, ...doc });
                    setContent(doc.content);
                  })
                  .catch((e) => setError(errorMessage(e, failedSkill)))
                  .finally(() => setBusy(false));
              }}
            >
              <strong>{s.name}</strong>
              <span>
                {s.enabled ? t("Active", "활성") : t("Inactive", "비활성")}
                {!s.editable ? ` · ${t("Read only", "읽기 전용")}` : ""}
              </span>
            </Item>
          ))}
        </div>
      )}
    </div>
  );
}
