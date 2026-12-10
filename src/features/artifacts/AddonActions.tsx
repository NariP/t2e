import { useDirectory } from "../organizations/store";
import { ScriptRunner } from "./ScriptRunner";
import { useArtifactScope } from "./active-scope";
import type { Artifact } from "./author";
export function AddonActions({ item }: { item: Artifact }) {
  const selected = useArtifactScope();
  const { directory } = useDirectory();
  const context =
    selected ??
    (directory?.current ? { organization: directory.current, project: undefined } : null);
  const scripts = (item.bundle.manifest.scripts ?? []).filter((e) => {
    const d = item.bundle.files[e];
    return d?.type === "steps" && d.calls?.length;
  });
  if (!scripts.length) return null;
  if (!context)
    return <p>Choose an organization or project to use this add-on’s connector actions.</p>;
  return scripts.map((e) => (
    <div key={`${item.id}:${item.revision}:${e}:${context.organization}:${context.project ?? ""}`}>
      <p>{item.bundle.files[e].type === "steps" ? item.bundle.files[e].steps.join(" → ") : e}</p>
      <ScriptRunner item={item} context={context} entry={e} items={[]} onSave={() => {}} />
    </div>
  ));
}
