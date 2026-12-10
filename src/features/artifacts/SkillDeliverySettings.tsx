import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { type Bot, type Project, query } from "../workspace/api";
import type { Artifact } from "./author";
type Route = { id: string; actor: string; topic: string; source: string; runner: string };
type Skill = { folder: string; name: string; scope: string; enabled: boolean };
export function SkillDeliverySettings({
  workflow,
  organization,
  projects,
}: { workflow: Artifact; organization: string; projects: Project[] }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Route[]>([]);
  const [source, setSource] = useState("");
  const [runner, setRunner] = useState("codex");
  const [folder, setFolder] = useState("");
  const [actor, setActor] = useState("");
  const [bots, setBots] = useState<Bot[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    if (open)
      Promise.all([
        invoke<Route[]>("skill_delivery", {
          request: { op: "list", organization, workflow: workflow.id },
        }),
        query<Bot[]>({ kind: "bots" }),
      ]).then(
        ([r, b]) => {
          if (active) {
            setRows(r);
            setBots(b);
          }
        },
        (e) => {
          if (active) setError(String(e));
        },
      );
    return () => {
      active = false;
    };
  }, [open, organization, workflow.id]);
  useEffect(() => {
    let active = true;
    setSkills([]);
    setFolder("");
    if (source)
      invoke<Skill[]>("runner_skills", { project: source, runner }).then(
        (rows) => {
          if (active) setSkills(rows.filter((s) => s.scope === "Project" && s.enabled));
        },
        (e) => {
          if (active) setError(String(e));
        },
      );
    return () => {
      active = false;
    };
  }, [source, runner]);
  async function edit(request: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setRows(
          await invoke<Route[]>("skill_delivery", {
            request: { organization, workflow: workflow.id, ...request },
          }),
        );
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  const spaces = [...projects, ...bots];
  return (
    <section>
      {!open ? (
        <Button variant="outline" onClick={() => setOpen(true)}>
          Configure skill delivery
        </Button>
      ) : (
        <>
          <Label>
            Skill project{" "}
            <Select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">Choose source project</option>
              {projects
                .filter((p) => p.org === organization)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </Select>
          </Label>
          <Label>
            Skill runner{" "}
            <Select value={runner} onChange={(e) => setRunner(e.target.value)}>
              {["codex", "claude", "gemini"].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </Select>
          </Label>
          <Label>
            Project skill{" "}
            <Select value={folder} onChange={(e) => setFolder(e.target.value)}>
              <option value="">Choose active skill</option>
              {skills.map((s) => (
                <option key={s.folder} value={s.folder}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Label>
          <Label>
            Authorized conversation space{" "}
            <Select value={actor} onChange={(e) => setActor(e.target.value)}>
              <option value="">Choose project or bot</option>
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.org} · {s.name}
                </option>
              ))}
            </Select>
          </Label>
          <Button
            disabled={busy || !source || !folder || !actor}
            onClick={() => void edit({ op: "bind", actor, source, runner, folder })}
          >
            Allow skill delivery
          </Button>
          <ul>
            {rows.map((r) => (
              <li key={r.id} data-actor={r.actor}>
                {r.topic} · {spaces.find((s) => s.id === r.actor)?.name ?? r.actor}{" "}
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void edit({ op: "remove", id: r.id })}
                >
                  Remove permission
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
