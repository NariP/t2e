import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import type { RunnerId } from "../onboarding/model";
import { type Tier, modelForTier, tierNames } from "../organizations/preferences";
import { usePreferences } from "../organizations/preferences-store";
import { type Project, mutate, query } from "./api";
interface Link {
  parent: string;
  child: string;
  parentSpace: string;
  childSpace: string;
  parentTitle: string;
  childTitle: string;
  state: string;
  request: string;
}
interface Props {
  id: string;
  org: string | null;
  projects: Project[];
  runner: RunnerId;
  model: string;
  effort: string;
  ko: boolean;
  onDone: () => Promise<void>;
  onOpen: (space: string, id: string) => void;
}
export function Assignments({
  id,
  org,
  projects,
  runner,
  model,
  effort,
  ko,
  onDone,
  onOpen,
}: Props) {
  const { value: prefs } = usePreferences();
  const [tier, setTier] = useState<Tier>("build");
  const [links, setLinks] = useState<Link[]>([]);
  const [target, setTarget] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = (en: string, kr: string) => (ko ? kr : en);
  const available = projects.filter((p) => !org || org === p.org);
  useEffect(() => {
    let live = true;
    void query<Link[]>({ kind: "relations", id })
      .then((v) => {
        if (live) setLinks(v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [id]);
  async function assign() {
    const request = crypto.randomUUID();
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const child = await mutate<{ id: string }>({
          kind: "delegate",
          from: id,
          project: target,
          text,
          request,
        });
        const choice = prefs ? modelForTier(prefs, tier, runner) : { model, effort };
        await invoke("workspace_run", {
          request: { id: child.id, text, request },
          options: {
            runner,
            model: choice.model || model,
            effort: choice.effort || effort || null,
          },
        });
        setText("");
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        try {
          setLinks(await query<Link[]>({ kind: "relations", id }));
          await onDone();
        } catch (e) {
          setError(String(e));
        }
        setBusy(false);
      },
    );
  }
  return (
    <section aria-label={t("Project tasks", "프로젝트 작업")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void assign();
        }}
      >
        <Label>
          {t("Model tier", "모델 등급")}
          <Select value={tier} onChange={(e) => setTier(e.target.value as Tier)}>
            {tierNames.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </Select>
        </Label>
        <Label>
          {t("Target project", "대상 프로젝트")}
          <Select required value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">{t("Choose a project", "프로젝트 선택")}</option>
            {available.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Label>
        <Label>
          {t("Assignment", "맡길 작업")}
          <Textarea value={text} onChange={(e) => setText(e.target.value)} required />
        </Label>
        <Button
          type="submit"
          disabled={busy || !text.trim() || !available.some((p) => p.id === target)}
        >
          {busy
            ? t("Running task…", "작업 실행 중…")
            : t("Start project task", "프로젝트 작업 시작")}
        </Button>
      </form>
      {links.map((l) => (
        <p key={l.request}>
          <Button
            variant="link"
            onClick={() =>
              onOpen(
                l.parent === id ? l.childSpace : l.parentSpace,
                l.parent === id ? l.child : l.parent,
              )
            }
          >
            {l.parent === id ? l.childTitle : l.parentTitle}
          </Button>{" "}
          · {l.state}
          {l.state === "ready" && l.parent === id && !busy && (
            <Button
              variant="ghost"
              onClick={() => {
                void mutate({ kind: "cancelAssignment", parent: id, request: l.request })
                  .then(() => query<Link[]>({ kind: "relations", id }))
                  .then(setLinks)
                  .catch((e) => setError(String(e)));
              }}
            >
              {t("Cancel assignment", "맡긴 일 취소")}
            </Button>
          )}
        </p>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
