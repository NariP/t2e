import { publishOnSuccess } from "@/lib/signals";
import { invoke } from "@tauri-apps/api/core";
import type { Artifact, ArtifactContext, Bundle } from "./author";
export type Catalog = {
  name: string;
  packages: {
    packageId: string;
    name: string;
    repository: string;
    commit: string;
    path?: string;
  }[];
};
export const recommendedList = () =>
  invoke<Catalog>("artifact_market", { request: { op: "recommended" } });
export const reviewedPackage = (packageId: string) =>
  invoke<SourcePreview>("artifact_market", { request: { op: "reviewed", packageId } });
export const marketList = (url: string) =>
  invoke<Catalog>("artifact_market", { request: { op: "list", url } });
export const marketPackage = (url: string, packageId: string) =>
  invoke<SourcePreview>("artifact_market", { request: { op: "preview", url, packageId } });
export type Context = ArtifactContext | null;
export type SourcePreview = { origin: string; commit: string | null; bundle: Bundle };
export function artifactRequest<T>(request: Record<string, unknown>) {
  return publishOnSuccess(
    "artifact_library",
    { request },
    invoke<T>("artifact_library", { request }),
  );
}
export const library = {
  get: (id: string, context: Context) => artifactRequest<Artifact>({ op: "get", id, context }),
  list: (context: Context) => artifactRequest<Artifact[]>({ op: "list", context }),
  preview: (bundle: Bundle) => artifactRequest<Bundle>({ op: "preview", bundle }),
  create: (bundle: Bundle, context: Context, requestId: string) =>
    artifactRequest<Artifact>({ op: "create", bundle, context, requestId }),
  edit: (item: Artifact, bundle: Bundle, context: Context) =>
    artifactRequest<Artifact>({
      op: "edit",
      id: item.id,
      revision: item.revision,
      bundle,
      context,
    }),
  install: ({ origin, bundle }: SourcePreview, context: Context) =>
    artifactRequest<Artifact>({ op: "install", origin, bundle, context }),
  copy: (id: string, requestId: string, context: Context) =>
    artifactRequest<Artifact>({ op: "copy", id, requestId, context }),
  share: (item: Artifact, grants: ArtifactContext[], context: ArtifactContext) =>
    artifactRequest<Artifact>({
      op: "share",
      id: item.id,
      revision: item.revision,
      grants,
      context,
    }),
  export: (id: string, context: Context) => artifactRequest<string>({ op: "export", id, context }),
  local: () => invoke<SourcePreview | null>("pick_artifact_folder"),
  git: (url: string) => invoke<SourcePreview>("preview_artifact_git", { url }),
};
