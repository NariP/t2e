import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { ALL, PERSONAL, currentOrg, isTag, orgName } from "@/lib/orgs";
import { useState } from "react";
import type { ArtifactContext } from "../artifacts/author";
import { type Text, useDisplayLanguage, useText } from "../organizations/language";
import { AddonFrame, type FrameRequest } from "./AddonFrame";
import { isAddonView } from "./frame-document";
import { type AddonJob, addonJobKey, startAddonScript, useAddonJob } from "./jobs";
import type { AddonTab } from "./model";
import { addonName } from "./names";

export function scopeContext(scope: string): ArtifactContext {
  const [org = ALL, kind, project] = scope.split(":");
  const fallback = currentOrg === ALL ? PERSONAL : currentOrg;
  const organization = isTag(org) ? org : fallback;
  return kind === "project" && project && project !== "none" && isTag(org)
    ? { org: organization, projectId: project }
    : { org: organization };
}

function jobText(t: Text, job: AddonJob) {
  if (job.state === "running") return t("Running…", "실행 중…");
  if (job.state === "done")
    return t("Done ({completed}/{total}) {results}", "완료 ({completed}/{total}) {results}", {
      completed: job.completed ?? 0,
      total: job.total ?? 0,
      results: JSON.stringify(job.results ?? []),
    });
  return t("Interrupted: {error}", "중단됨: {error}", { error: job.error ?? "" });
}

function ScriptRow({
  tab,
  script,
  context,
}: {
  tab: AddonTab;
  script: string;
  context: ArtifactContext;
}) {
  const t = useText();
  const job = useAddonJob(addonJobKey(tab.addon.id, script, context));
  const doc = tab.addon.bundle.files[script];
  const label = doc?.type === "steps" ? (doc.steps[0] ?? script) : script;
  return (
    <li className="addon-script flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="min-w-0 flex-1">{label}</span>
      <Button
        variant="outline"
        size="sm"
        disabled={job?.state === "running"}
        onClick={() => void startAddonScript(tab.addon, script, context)}
      >
        {t("Run {label}", "{label} 실행", { label })}
      </Button>
      {job && (
        <output className="w-full text-[13px] text-muted-foreground">{jobText(t, job)}</output>
      )}
    </li>
  );
}

export function AddonTabView({ tab, scope }: { tab: AddonTab; scope: string }) {
  const t = useText();
  const language = useDisplayLanguage();
  const context = scopeContext(scope);
  const [notice, setNotice] = useState("");
  const manifest = tab.addon.bundle.manifest;
  const view = tab.addon.bundle.files[tab.panel.entry];
  const scripts = (manifest.scripts ?? []).filter(
    (s) => tab.addon.bundle.files[s]?.type === "steps",
  );
  const request = (r: FrameRequest) => {
    if ((r.addon && r.addon !== tab.addon.id) || !scripts.includes(r.script)) {
      setNotice(
        t(
          "Actions from other add-ons or unregistered actions do not run.",
          "다른 애드온이나 등록되지 않은 동작은 실행하지 않아요.",
        ),
      );
      return;
    }
    setNotice("");
    void startAddonScript(tab.addon, r.script, context);
  };
  return (
    <section className="tool-pane" aria-label={tab.title}>
      <header className="flex flex-col gap-1">
        <h2>{tab.title}</h2>
        <small className="text-xs text-muted-foreground">
          {addonName(manifest, language)} {manifest.version} · {orgName(context.org)}
        </small>
      </header>
      {isAddonView(view) ? (
        <AddonFrame title={tab.title} view={view} onRequest={request} />
      ) : (
        <ErrorLine>
          {t(
            "Could not open this add-on's screen file: {entry}",
            "이 애드온의 화면 파일을 열 수 없어요: {entry}",
            { entry: tab.panel.entry },
          )}
        </ErrorLine>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
      {scripts.length > 0 && (
        <ul className="addon-scripts" aria-label={t("Add-on actions", "애드온 동작")}>
          {scripts.map((script) => (
            <ScriptRow key={script} tab={tab} script={script} context={context} />
          ))}
        </ul>
      )}
    </section>
  );
}
