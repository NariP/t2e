import type { Artifact, ArtifactContext } from "./author";
export function scheduleArtifact(item: Artifact, context: ArtifactContext) {
  const reference = {
    id: item.id,
    organization: context.organization,
    project: context.project ?? null,
  };
  window.sessionStorage.setItem("t2e:routine-artifact", JSON.stringify(reference));
  window.location.hash = "jobs";
  window.dispatchEvent(new CustomEvent("t2e:routine-artifact", { detail: reference }));
}
