import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import type { Project } from "../workspace/api";
import { documentFor, readDocument, record } from "./procedure-document.mjs";
type Skill = { name: string; scope: string; folder: string; enabled: boolean };
export function Procedure({
  org,
  url,
  steps,
  ko,
}: { org: string; url: string; steps: string[]; ko: boolean }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [project, choose] = useState("");
  const [skills, list] = useState<Skill[]>([]);
  const [runner, setRunner] = useState("codex");
  const [slug, name] = useState("");
  const [notice, show] = useState("");
  const [busy, block] = useState(false);
  const t = (en: string, kr: string) => (ko ? kr : en);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    block(true);
    show("");
    await attempt(
      work,
      async (e) => show(String(e)),
      async () => block(false),
    );
  }
  async function options(id: string, ai: string) {
    list([]);
    if (id) {
      const all = await invoke<Skill[]>("runner_skills", { project: id, runner: ai });
      list(
        all.filter(
          (s) =>
            s.scope === "Project" &&
            s.enabled &&
            s.folder.split(":").at(-1)?.startsWith("t2e-browser-"),
        ),
      );
    }
  }
  const params = { project, runner };
  return (
    <section>
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() =>
          run(async () =>
            setProjects(
              (
                await invoke<Project[]>("workspace_query", { request: { kind: "projects" } })
              ).filter((p) => p.org === org),
            ),
          )
        }
      >
        {t("Browser procedure skills", "브라우저 절차 스킬")}
      </Button>
      {projects && (
        <>
          <label>
            {t("Skill project", "스킬 프로젝트")}
            <select
              value={project}
              onChange={(e) => {
                const id = e.target.value;
                choose(id);
                void run(() => options(id, runner));
              }}
            >
              <option value="">{t("Choose project", "프로젝트 선택")}</option>
              {projects.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Skill runner", "스킬 실행기")}
            <select
              value={runner}
              onChange={(e) => {
                const ai = e.target.value;
                setRunner(ai);
                void run(() => options(project, ai));
              }}
            >
              {["codex", "claude", "gemini"].map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          {project && (
            <>
              <label>
                {t("Browser skill name", "브라우저 스킬 이름")}
                <input maxLength={48} value={slug} onChange={(e) => name(e.target.value)} />
              </label>
              <Button
                disabled={busy || !steps.length || !/^[a-z0-9-]{1,48}$/.test(slug)}
                onClick={() =>
                  run(async () => {
                    const folder = `t2e-browser-${slug}`;
                    await invoke("runner_skill_change", {
                      ...params,
                      change: {
                        op: "create",
                        scope: "Project",
                        folder,
                        content: documentFor(folder, record(url, steps)),
                      },
                    });
                    await options(project, runner);
                    show(
                      t(
                        "Saved in the project's skill directory.",
                        "프로젝트 스킬 폴더에 저장했어요.",
                      ),
                    );
                  })
                }
              >
                {t("Save reviewed steps as skill", "검토한 단계 스킬로 저장")}
              </Button>
              {skills.map((s) => (
                <Button
                  key={s.folder}
                  disabled={busy}
                  variant="ghost"
                  onClick={() =>
                    run(async () => {
                      const doc = await invoke<{ content: string }>("runner_skill_change", {
                        ...params,
                        change: { op: "read", scope: "Project", folder: s.folder },
                      });
                      show(readDocument(doc.content, url).steps.join(" → "));
                    })
                  }
                >
                  {t("Review skill", "스킬 다시 검토")} · {s.name}
                </Button>
              ))}
            </>
          )}
        </>
      )}
      {notice && <output>{notice}</output>}
    </section>
  );
}
