import type { Context as NativeArtifactContext } from "@/lib/ipc.generated";
import { notificationDeclarations, notifications } from "#notification-declarations";
import type { Names } from "../addons/names";

export type Kind = "connector" | "addon" | "workflow" | "script";
export type Action = {
  id: string;
  title: string;
  path: string;
  operation: "create" | "read" | "update" | "delete";
};
export type ToolStep = { connector: string; revision: number; action: string; input?: string };
export type Document =
  | { type: "journalEvent"; topic: string; prefix: string }
  | {
      type: "simulator";
      label: string;
      min: number;
      max: number;
      initial: number;
      values: number[];
    }
  | { type: "list"; items: string[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "steps"; steps: string[]; calls?: ToolStep[] };
export type FlowCondition = { left: unknown; op: string; right?: unknown };
export type FlowStep = {
  id: string;
  do?: string;
  check?: string;
  redo?: string;
  ask?: string;
  type?: string;
  choices?: string[];
  code?: { language?: string; source?: string; file?: string };
  input?: Record<string, unknown>;
  each?: string;
  when?: FlowCondition;
  if?: FlowCondition;
  then?: FlowStep[];
  else?: FlowStep[];
  repeat?: { while: FlowCondition; max: number };
  steps?: FlowStep[];
};
export type Manifest = {
  schemaVersion: 1;
  packageId: string;
  name: string;
  names?: Names;
  version: string;
  kind: Kind;
  baseUrl?: string;
  requiresAuth?: boolean;
  workerSource?: boolean;
  engine?: unknown;
  auth?: "basic" | { header: string };
  service?: string;
  provider?: "recordLookup" | "deployment" | "githubPulls" | "cloudResources" | "generation";
  actions?: Action[];
  steps?: (string | FlowStep)[];
  calls?: ToolStep[];
  panels?: { id: string; title: string; titles?: Names; entry: string }[];
  headers?: {
    id: string;
    title: string;
    titles?: Names;
    panel: string;
    placement?: "button" | "menu";
  }[];
  scripts?: string[];
  pages?: { service: string; host: string; paths: string[] }[];
};
export type Bundle = { manifest: Manifest; files: Record<string, Document> };
export type ArtifactContext = Pick<NativeArtifactContext, "org"> &
  Partial<Pick<NativeArtifactContext, "projectId">>;
export type Artifact = {
  id: string;
  revision: number;
  owner: string | null;
  grants: ArtifactContext[];
  origin: string | null;
  folder: string;
  bundle: Bundle;
};
const resourceServices = {
  githubResources: ["github", "GitHub repositories", "https://api.github.com", "/user/repos"],
  gcpResources: [
    "gcp",
    "GCP projects",
    "https://cloudresourcemanager.googleapis.com",
    "/v1/projects",
  ],
  vercelResources: ["vercel", "Vercel projects", "https://api.vercel.com", "/v9/projects"],
  oracleResources: ["oracle", "Oracle compartments", "https://cloud.oracle.com", "/compartments"],
  sentryResources: ["sentry", "Sentry projects", "https://sentry.io", "/api/0/organizations"],
  clarityResources: [
    "clarity",
    "Clarity insights",
    "https://www.clarity.ms",
    "/export-data/api/v1/project-live-insights",
  ],
} as const;
function isResource(id: string): id is keyof typeof resourceServices {
  return Object.hasOwn(resourceServices, id);
}
export const serviceNames = {
  githubResources: resourceServices.githubResources[1],
  gcpResources: resourceServices.gcpResources[1],
  vercelResources: resourceServices.vercelResources[1],
  oracleResources: resourceServices.oracleResources[1],
  sentryResources: resourceServices.sentryResources[1],
  clarityResources: resourceServices.clarityResources[1],
  ...(Object.fromEntries(notifications.map((spec) => [spec.id, spec.names.en])) as Record<
    keyof typeof notificationDeclarations,
    string
  >),
} as const;
export type ServiceId = keyof typeof serviceNames;
export function serviceBundle(id: ServiceId): Bundle {
  if (isResource(id)) {
    const [service, name, baseUrl, path] = resourceServices[id];
    return {
      files: {},
      manifest: {
        schemaVersion: 1,
        kind: "connector",
        packageId: `resources-${service}`,
        name,
        version: "1.0.0",
        requiresAuth: true,
        provider: "cloudResources",
        baseUrl,
        actions: [{ id: service, title: "List resources", operation: "read", path }],
      },
    };
  }
  const declaration = notificationDeclarations[id];
  const header = "header" in declaration.auth ? declaration.auth.header : undefined;
  const actions: Action[] =
    "actions" in declaration
      ? declaration.actions.map((a) => ({
          ...a,
          operation: a.operation as Action["operation"],
        }))
      : (() => {
          const feed =
            "notifications" in declaration.does ? declaration.does.notifications : undefined;
          const reply = "reply" in declaration.does ? declaration.does.reply : undefined;
          return [
            ...(feed
              ? [
                  {
                    id: "collect",
                    title: "title" in feed ? feed.title : "Read notifications",
                    operation: "read" as const,
                    path: feed.path,
                  },
                ]
              : []),
            ...(reply
              ? [{ id: "reply", title: "Reply", operation: "create" as const, path: reply.path }]
              : []),
          ];
        })();
  return {
    files: {},
    manifest: {
      schemaVersion: 1,
      packageId: declaration.id,
      name: declaration.names.en,
      version: "1.0.0",
      kind: "connector",
      service: declaration.id,
      baseUrl: declaration.origins[0],
      requiresAuth: declaration.auth.kind !== "none",
      ...(header ? { auth: { header } } : {}),
      actions,
    },
  };
}
