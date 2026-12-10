import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";

type Scope = "Project" | "User";
type Skill = { name: string; folder: string; scope: Scope; editable: boolean; enabled: boolean };
type Document = { content: string; revision: string; enabled: boolean };
type Draft = { skill: Skill; doc: Document; creating: boolean };

export function SkillManager({
  project,
  runner,
  ko,
}: { project: string | null; runner: string; ko: boolean }) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const [rows, setRows] = useState<Skill[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    invoke<Skill[]>("runner_skills", { project, runner })
      .then((r) => {
        if (live) setRows(r);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [project, runner]);
  async function open(skill: Skill) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const doc = await invoke<Document>("runner_skill_change", {
          project,
          runner,
          change: { op: "read", scope: skill.scope, folder: skill.folder },
        });
        setDraft({ skill, doc, creating: false });
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  async function apply(op: "create" | "save" | "enable" | "disable") {
    if (!draft) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await invoke("runner_skill_change", {
          project,
          runner,
          change: {
            op,
            scope: draft.skill.scope,
            folder: draft.skill.folder,
            content: draft.doc.content,
            revision: draft.doc.revision,
          },
        });
        setRows(await invoke<Skill[]>("runner_skills", { project, runner }));
        setDraft(null);
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  function create() {
    setError("");
    setDraft({
      creating: true,
      skill: {
        name: "",
        folder: "",
        scope: project ? "Project" : "User",
        editable: true,
        enabled: true,
      },
      doc: { content: "---\nname: \ndescription: \n---\n", revision: "", enabled: true },
    });
  }
  return (
    <section aria-label={t("Installed skills", "설치한 스킬")}>
      <h3>{t("Installed skills", "설치한 스킬")}</h3>
      <Button onClick={create} disabled={busy}>
        {t("New skill", "스킬 만들기")}
      </Button>
      {!rows.length && !error && <p>{t("No skills found.", "설치한 스킬이 없습니다.")}</p>}
      {rows.map((s) => (
        <Button key={s.scope + s.folder} disabled={busy} onClick={() => open(s)}>
          {s.scope === "User" ? t("User", "사용자") : t("Project", "프로젝트")} · {s.name}
          {s.enabled ? "" : t(" (disabled)", " (꺼짐)")}
        </Button>
      ))}
      {draft && (
        <fieldset disabled={busy}>
          <legend>{draft.creating ? t("New skill", "새 스킬") : draft.skill.name}</legend>
          {draft.creating && (
            <>
              <Label>
                {t("Skill scope", "스킬 범위")}
                <Select
                  value={draft.skill.scope}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      skill: { ...draft.skill, scope: e.target.value as Scope },
                    })
                  }
                >
                  {project && <option value="Project">{t("Project", "프로젝트")}</option>}
                  <option value="User">{t("User", "사용자")}</option>
                </Select>
              </Label>
              <Label>
                {t("Skill folder", "스킬 폴더")}
                <Input
                  value={draft.skill.folder}
                  onChange={(e) =>
                    setDraft({ ...draft, skill: { ...draft.skill, folder: e.target.value } })
                  }
                />
              </Label>
            </>
          )}
          <Label>
            {t("Skill document", "스킬 문서")}
            <Textarea
              rows={10}
              readOnly={!draft.skill.editable}
              value={draft.doc.content}
              onChange={(e) =>
                setDraft({ ...draft, doc: { ...draft.doc, content: e.target.value } })
              }
            />
          </Label>
          {draft.skill.editable ? (
            <Button
              disabled={draft.creating && !draft.skill.folder}
              onClick={() => apply(draft.creating ? "create" : "save")}
            >
              {draft.creating ? t("Create skill", "스킬 생성") : t("Save skill", "스킬 저장")}
            </Button>
          ) : (
            <p>{t("Linked document · read only", "연결된 문서 · 읽기 전용")}</p>
          )}
          {!draft.creating && draft.skill.editable && (
            <Button onClick={() => apply(draft.doc.enabled ? "disable" : "enable")}>
              {draft.doc.enabled ? t("Disable skill", "스킬 끄기") : t("Enable skill", "스킬 켜기")}
            </Button>
          )}
          <Button variant="ghost" onClick={() => setDraft(null)}>
            {t("Close editor", "편집기 닫기")}
          </Button>
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
