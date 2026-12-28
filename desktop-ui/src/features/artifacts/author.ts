import type { Context as NativeArtifactContext } from "@/lib/ipc.generated";
import {
  notificationDeclarations,
  notifications,
  resourceDeclarations,
} from "#notification-declarations";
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
  provider?: "recordLookup" | "githubPulls" | "generation";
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
function isResource(id: string): id is keyof typeof resourceDeclarations {
  return Object.hasOwn(resourceDeclarations, id);
}
export const serviceNames = {
  githubResources: resourceDeclarations.githubResources.names.en,
  gcpResources: resourceDeclarations.gcpResources.names.en,
  vercelResources: resourceDeclarations.vercelResources.names.en,
  oracleResources: resourceDeclarations.oracleResources.names.en,
  sentryResources: resourceDeclarations.sentryResources.names.en,
  clarityResources: resourceDeclarations.clarityResources.names.en,
  ...(Object.fromEntries(notifications.map((spec) => [spec.id, spec.names.en])) as Record<
    keyof typeof notificationDeclarations,
    string
  >),
} as const;
export type ServiceId = keyof typeof serviceNames;
export function serviceBundle(id: ServiceId): Bundle {
  if (isResource(id)) {
    const { id: service, packageId, names, origins, actions } = resourceDeclarations[id];
    return {
      files: {},
      manifest: {
        schemaVersion: 1,
        kind: "connector",
        packageId,
        name: names.en,
        version: "1.0.0",
        requiresAuth: true,
        service,
        baseUrl: origins[0],
        actions: actions.map((a) => ({ ...a, operation: "read" as const })),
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
