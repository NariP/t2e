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
  provider?:
    | "recordLookup"
    | "telegram"
    | "deployment"
    | "githubPulls"
    | "cloudResources"
    | "generation"
    | "googleCalendar"
    | "googleGmail"
    | "slack";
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
export function calendarBundle(): Bundle {
  return {
    files: {},
    manifest: {
      schemaVersion: 1,
      packageId: "google-calendar",
      name: "Google Calendar",
      version: "1.0.0",
      kind: "connector",
      provider: "googleCalendar",
      baseUrl: "https://www.googleapis.com",
      requiresAuth: true,
      actions: [
        {
          id: "today",
          title: "Today's calendar",
          operation: "read",
          path: "/calendar/v3/users/me/calendarList",
        },
        { id: "list", title: "List events", operation: "read", path: "/calendar/v3/calendars" },
        { id: "get", title: "Get event", operation: "read", path: "/calendar/v3/calendars" },
        {
          id: "create",
          title: "Create event",
          operation: "create",
          path: "/calendar/v3/calendars",
        },
        {
          id: "update",
          title: "Update event",
          operation: "update",
          path: "/calendar/v3/calendars",
        },
        {
          id: "delete",
          title: "Delete event",
          operation: "delete",
          path: "/calendar/v3/calendars",
        },
      ],
    },
  };
}
export function gmailBundle(): Bundle {
  return {
    files: {},
    manifest: {
      schemaVersion: 1,
      packageId: "google-gmail",
      name: "Gmail",
      version: "1.0.0",
      kind: "connector",
      provider: "googleGmail",
      baseUrl: "https://www.googleapis.com",
      requiresAuth: true,
      actions: [
        {
          id: "unread",
          title: "Unread mail",
          operation: "read",
          path: "/gmail/v1/users/me/messages",
        },
        {
          id: "important",
          title: "Important unread mail",
          operation: "read",
          path: "/gmail/v1/users/me/messages",
        },
        {
          id: "send",
          title: "Send mail",
          operation: "create",
          path: "/gmail/v1/users/me/messages/send",
        },
        {
          id: "delete",
          title: "Delete mail",
          operation: "delete",
          path: "/gmail/v1/users/me/messages",
        },
      ],
    },
  };
}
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
  telegram: "Telegram",
  googleCalendar: "Google Calendar",
  googleGmail: "Gmail",
  slack: "Slack",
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
  if (id === "telegram")
    return {
      files: {},
      manifest: {
        schemaVersion: 1,
        packageId: "telegram",
        name: "Telegram",
        version: "1.0.0",
        kind: "connector",
        provider: "telegram",
        baseUrl: "https://telegram.org",
        requiresAuth: true,
        actions: [
          { id: "collect", title: "Unread Telegram messages", operation: "read", path: "/unread" },
        ],
      },
    };

  if (id === "googleCalendar") return calendarBundle();
  if (id === "googleGmail") return gmailBundle();
  if (id !== "slack") {
    const declaration = notificationDeclarations[id];
    const { notifications, reply } = declaration.does;
    const header = "header" in declaration.auth ? declaration.auth.header : undefined;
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
        actions: [
          {
            id: "collect",
            title: "Read notifications",
            operation: "read",
            path: notifications.path,
          },
          { id: "reply", title: "Reply", operation: "create", path: reply.path },
        ],
      },
    };
  }
  return {
    files: {},
    manifest: {
      schemaVersion: 1,
      packageId: id,
      name: serviceNames[id],
      version: "1.0.0",
      kind: "connector",
      provider: id,
      baseUrl: "https://slack.com",
      requiresAuth: true,
      actions: [
        {
          id: "collect",
          title: "Read notifications",
          operation: "read",
          path: "/api/conversations.history",
        },
        { id: "reply", title: "Reply", operation: "create", path: "/api/chat.postMessage" },
      ],
    },
  };
}
