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
  | { type: "inboxLookup"; prefix: string; field: string }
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
export type Manifest = {
  schemaVersion: 1;
  packageId: string;
  name: string;
  version: string;
  kind: Kind;
  baseUrl?: string;
  requiresAuth?: boolean;
  provider?:
    | "recordLookup"
    | "telegram"
    | "deployment"
    | "githubPulls"
    | "cloudResources"
    | "mixpanel"
    | "geminiText"
    | "generation"
    | "openMeteo"
    | "googleCalendar"
    | "googleGmail"
    | "slack"
    | "notion"
    | "figma";
  actions?: Action[];
  steps?: string[];
  calls?: ToolStep[];
  panels?: { id: string; title: string; entry: string }[];
  headers?: { id: string; title: string; panel: string; placement?: "button" | "menu" }[];
  scripts?: string[];
  pages?: { service: string; host: string; paths: string[] }[];
};
export type Bundle = { manifest: Manifest; files: Record<string, Document> };
export type ArtifactContext = { organization: string; project?: string };
export type Artifact = {
  id: string;
  revision: number;
  owner: string | null;
  grants: ArtifactContext[];
  origin: string | null;
  folder: string;
  bundle: Bundle;
};
export type Intent =
  | { type: "block"; name: string; panel: string }
  | { type: "read"; subject: string }
  | { type: "runScript"; name: string; inputs: unknown }
  | { type: "calendarToday" }
  | { type: "calendar"; action: string; body: unknown }
  | { type: "draft"; bundle: Bundle }
  | {
      type: "search";
      name: string;
      action: "open" | "export" | "copy" | "edit" | "list" | "schedule" | "run";
      revision?: string;
    }
  | { type: "invoke"; name: string; actionId: string; body?: unknown }
  | { type: "error"; reason: string };

export function template(kind: Kind, name: string, description = ""): Bundle {
  const manifest: Manifest = {
    schemaVersion: 1,
    packageId: crypto.randomUUID(),
    name,
    version: "1.0.0",
    kind,
  };
  const files: Bundle["files"] = {};
  const parts = description
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  if (kind === "workflow" || kind === "script") manifest.steps = parts.length ? parts : [name];
  if (kind === "connector") {
    manifest.baseUrl = "";
    manifest.actions = [{ id: "list", title: "List items", operation: "read", path: "/" }];
  }
  if (kind === "addon") {
    const headless = /headless|without (?:a )?(?:screen|ui)|화면\s*없/i.test(description);
    manifest.panels = [];
    manifest.headers = [];
    manifest.scripts = [];
    if (headless) {
      manifest.scripts.push("scripts/main.json");
      files["scripts/main.json"] = /event|이벤트/iu.test(description)
        ? { type: "journalEvent", topic: "journal", prefix: "" }
        : { type: "steps", steps: parts.length ? parts : [name] };
    } else {
      manifest.panels.push({ id: "main", title: name, entry: "views/main.json" });
      files["views/main.json"] = { type: "list", items: parts.length ? parts : [name] };
      if (/header|menu|메뉴|헤더/i.test(description))
        manifest.headers.push({
          id: "open",
          title: name,
          panel: "main",
          placement: /menu|메뉴/i.test(description) ? "menu" : "button",
        });
    }
  }
  return { manifest, files };
}

const kindNames: Record<string, Kind> = {
  workflow: "workflow",
  워크플로: "workflow",
  워크플로우: "workflow",
  script: "script",
  스크립트: "script",
  addon: "addon",
  "add-on": "addon",
  애드온: "addon",
  connector: "connector",
  커넥터: "connector",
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
  mixpanel: "Mixpanel",
  mixpanelExport: "Mixpanel export",
  telegram: "Telegram",
  googleCalendar: "Google Calendar",
  googleGmail: "Gmail",
  slack: "Slack",
  notion: "Notion",
  figma: "Figma",
} as const;
export type ServiceId = keyof typeof serviceNames;
export function serviceBundle(id: ServiceId, region: "us" | "eu" | "in" = "us"): Bundle {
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
  if (id === "mixpanel" || id === "mixpanelExport") {
    const exp = id === "mixpanelExport";
    const hosts = exp
      ? { us: "data", eu: "data-eu", in: "data-in" }
      : { us: "", eu: "eu", in: "in" };
    const part = hosts[region];
    const host = part ? `${part}.mixpanel.com` : "mixpanel.com";
    return {
      files: {},
      manifest: {
        schemaVersion: 1,
        packageId: `${id}-${region}`,
        kind: "connector",
        version: "1.0.0",
        name: serviceNames[id],
        baseUrl: `https://${host}`,
        requiresAuth: true,
        provider: "mixpanel",
        actions: exp
          ? [{ id: "export", operation: "read", title: "Export events", path: "/api/2.0/export" }]
          : [
              {
                id: "events",
                operation: "read",
                title: "Event names",
                path: "/api/query/events/names",
              },
              {
                id: "segmentation",
                operation: "read",
                title: "Query segmentation",
                path: "/api/query/segmentation",
              },
            ],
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
  const source = (
    {
      slack: ["https://slack.com", "/api/conversations.history", "/api/chat.postMessage"],
      notion: ["https://api.notion.com", "/v1/comments", "/v1/comments"],
      figma: ["https://api.figma.com", "/v1/files", "/v1/files"],
    } as const
  )[id];
  return {
    files: {},
    manifest: {
      schemaVersion: 1,
      packageId: id,
      name: serviceNames[id],
      version: "1.0.0",
      kind: "connector",
      provider: id,
      baseUrl: source[0],
      requiresAuth: true,
      actions: [
        { id: "collect", title: "Read notifications", operation: "read", path: source[1] },
        { id: "reply", title: "Reply", operation: "create", path: source[2] },
      ],
    },
  };
}
export function calendarWindow(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { timeMin: start.toISOString(), timeMax: next.toISOString() };
}
export function parseArtifactMessage(message: string): Intent | null {
  const calendar = message
    .trim()
    .match(
      /^(?:캘린더 일정|calendar event)\s+(목록|조회|생성|수정|삭제|today|list|get|create|update|delete)\s*\|\s*(.+)$/isu,
    );
  if (calendar?.[1] && calendar?.[2]) {
    const actions: Record<string, string> = {
      목록: "list",
      조회: "get",
      생성: "create",
      수정: "update",
      삭제: "delete",
    };
    try {
      return {
        type: "calendar",
        action: actions[calendar[1]] ?? calendar[1].toLowerCase(),
        body: JSON.parse(calendar[2]),
      };
    } catch {
      return { type: "error", reason: "Enter the calendar event details as a JSON object." };
    }
  }
  const script = message
    .trim()
    .match(/^(?:run script|스크립트 실행)\s+([^|]+?)(?:\s*\|\s*(.+))?$/iu);
  if (script?.[1]) {
    try {
      return {
        type: "runScript",
        name: script[1].trim(),
        inputs: script[2] ? JSON.parse(script[2]) : {},
      };
    } catch {
      return { type: "error", reason: "Enter script inputs as a JSON object." };
    }
  }
  const block = message
    .trim()
    .match(/^(?:addon block|애드온 블록)\s+(.+?)\s*\|\s*([a-zA-Z0-9_.-]+)$/iu);
  if (block?.[1] && block?.[2]) return { type: "block", name: block[1].trim(), panel: block[2] };
  if (/^(?:connect telegram|텔레그램\s*연결(?:해줘)?)[.!?]?$/iu.test(message.trim()))
    return { type: "draft", bundle: serviceBundle("telegram") };
  const service = message
    .trim()
    .match(/^(?:connect (slack|notion|figma)|(슬랙|노션|피그마)\s*연결(?:해줘)?)[.!?]?$/i);
  if (service) {
    const known: Record<string, ServiceId> = {
      slack: "slack",
      슬랙: "slack",
      notion: "notion",
      노션: "notion",
      figma: "figma",
      피그마: "figma",
    };
    const id = known[(service[1] ?? service[2] ?? "").toLowerCase()];
    return id ? { type: "draft", bundle: serviceBundle(id) } : null;
  }
  if (/^(?:connect gmail|지메일\s*연결(?:해줘)?)[.!?]?$/i.test(message.trim()))
    return { type: "draft", bundle: gmailBundle() };
  if (/^(?:connect google calendar|구글\s*캘린더\s*연결(?:해줘)?)[.!?]?$/i.test(message.trim()))
    return { type: "draft", bundle: calendarBundle() };
  if (
    /^(?:today.s calendar|today.s events|오늘\s*일정(?:\s*(?:보여줘|조회|알려줘))?)[.!?]?$/i.test(
      message.trim(),
    )
  )
    return { type: "calendarToday" };

  if (
    /이\s*api\s*연결|커넥터\s*만들|connect\s+(?:this\s+)?api/i.test(message) &&
    /https?:\/\//i.test(message)
  ) {
    const endpoint = message.match(/https?:\/\/[^\s<>"']+/i)?.[0];
    try {
      const url = new URL(endpoint ?? "");
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
        throw Error();
      const noun = url.pathname.split("/").filter(Boolean).pop() ?? "items";
      const bundle = template("connector", url.hostname);
      bundle.manifest.baseUrl = url.origin;
      bundle.manifest.actions = [
        { id: "list", title: `List ${noun}`, operation: "read", path: url.pathname },
      ];
      return { type: "draft", bundle };
    } catch {
      return {
        type: "error",
        reason: "Enter an HTTPS endpoint without credentials or query parameters.",
      };
    }
  }
  const requestedAddon = message
    .trim()
    .match(/^(.{1,400}?)\s*애드온\s*(?:만들어\s*줘|생성해\s*줘)[.!?]?$/iu);
  if (requestedAddon?.[1]) {
    const description = requestedAddon[1].trim();
    const named = description.match(/["“‘']([^"”’'\n]{1,90})["”’']/u);
    const name = named?.[1] ?? (/화면\s*없/u.test(description) ? "Headless add-on" : "List panel");
    return {
      type: "draft",
      bundle: template("addon", name, description.replace(named?.[0] ?? "", "").trim()),
    };
  }
  const create = message.match(
    /^(?:create\s+(workflow|script|add-on|addon|connector)|(?:새\s*)?(워크플로우?|스크립트|애드온|커넥터)\s*(?:만들어(?:줘)?|생성))\s*[:：]\s*([^|]+?)(?:\s*\|\s*(.+))?$/i,
  );
  const creationKind = create && kindNames[(create[1] ?? create[2] ?? "").toLowerCase()];
  if (creationKind && create?.[3])
    return {
      type: "draft",
      bundle: template(creationKind, create[3].trim(), create[4]),
    };
  const invoke = message.match(
    /^(?:connector run|커넥터 실행)\s+(.+?)\s*\|\s*([a-zA-Z0-9_.-]+)(?:\s*\|\s*(.+))?$/i,
  );
  if (invoke?.[1] && invoke?.[2]) {
    try {
      return {
        type: "invoke",
        name: invoke[1].trim(),
        actionId: invoke[2],
        body: invoke[3] ? JSON.parse(invoke[3]) : undefined,
      };
    } catch {
      return { type: "error", reason: "Use valid JSON for the request body." };
    }
  }
  const search = message.match(
    /^(?:artifact|제작물)\s+(open|export|copy|edit|list|schedule|run|열기|내보내기|복사|수정|목록|예약|실행)\s*[:：]?\s+([^|]+?)(?:\s*\|\s*(.+))?$/i,
  );
  if (!search?.[1] || !search[2]) {
    const read = message
      .trim()
      .match(
        /^(?:(?:show|list|get)\s+(?:me\s+)?(.+?)|(.+?)(?:을|를)?\s*(?:보여\s*줘|조회해\s*줘))[.!?]?$/iu,
      );
    return read ? { type: "read", subject: (read[1] ?? read[2] ?? "").trim() } : null;
  }
  const action = (
    {
      list: "list",
      목록: "list",
      schedule: "schedule",
      예약: "schedule",
      run: "run",
      실행: "run",
      open: "open",
      열기: "open",
      export: "export",
      내보내기: "export",
      copy: "copy",
      복사: "copy",
      edit: "edit",
      수정: "edit",
    } as const
  )[search[1].toLowerCase() as "open"];
  return { type: "search", name: search[2].trim(), action, revision: search[3]?.trim() };
}

export function matchingArtifacts<T extends Pick<Artifact, "owner" | "bundle" | "id">>(
  rows: T[],
  name: string,
  org: string | undefined,
  listAll = false,
): T[] {
  const scoped = name.match(/^@([^\s]+)\s+(.+)$/u);
  const needle = (scoped?.[2] ?? name).toLocaleLowerCase();
  const matches = rows.filter(
    (row) =>
      (!scoped || row.owner?.toLocaleLowerCase() === scoped[1]?.toLocaleLowerCase()) &&
      (row.bundle.manifest.name.toLocaleLowerCase() === needle ||
        row.id.toLocaleLowerCase() === needle),
  );
  const owned = matches.filter((x) => x.owner === org);
  return !listAll && owned.length ? owned : matches;
}

const localizedResources: Record<string, string> = {
  products: "상품",
  orders: "주문",
  customers: "고객",
  invoices: "청구서",
  tasks: "작업",
  projects: "프로젝트",
  items: "항목",
};
function readSubject(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/^list (?:of )?|(?:\s*목록)$/gu, "")
    .trim();
}
export function matchingReadActions<T extends Pick<Artifact, "owner" | "bundle" | "id">>(
  rows: T[],
  subject: string,
  organization: string,
): { item: T; action: Action }[] {
  const query = readSubject(subject);
  if (!query) return [];
  return rows
    .filter((item) => item.owner === organization && item.bundle.manifest.kind === "connector")
    .flatMap((item) =>
      (item.bundle.manifest.actions ?? [])
        .filter((action) => {
          if (action.operation !== "read") return false;
          const title = readSubject(action.title);
          return title === query || (action.id === "list" && localizedResources[title] === query);
        })
        .map((action) => ({ item, action })),
    );
}
