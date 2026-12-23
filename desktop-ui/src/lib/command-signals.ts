export type DataTopic =
  | "workspaceChange"
  | "sessionsDeleted"
  | "recordsChange"
  | "vaultChange"
  | "settingsChange"
  | "connectorsChange"
  | "addonsChange"
  | "runnerProfilesChange"
  | "modelTiersChange"
  | "noticeChange"
  | "workersChange"
  | "profileSync";
type Args = Record<string, unknown>;
type Publish = {
  topic: DataTopic;
  when?: (args: Args) => boolean;
  detail?: (args: Args) => unknown;
};
export type SendTopic = (topic: DataTopic, detail: unknown) => void;

const on = (...topics: DataTopic[]): Publish[] => topics.map((topic) => ({ topic }));
const records = (key: string, when?: Publish["when"]): Publish[] => [
  { topic: "recordsChange", detail: () => key, when },
];
const request = (args: Args) => (args.request ?? {}) as Args;
const workerAction = (args: Args) => (args.action ?? {}) as Args;
const workerRequest = (args: Args) => (workerAction(args).request ?? {}) as Args;
const workerInput = (args: Args) => (workerRequest(args).input ?? {}) as Args;

export const commandSignals: Readonly<Record<string, readonly Publish[]>> = {
  today_control: [
    {
      topic: "recordsChange",
      when: (args) =>
        ["selectSuggestion", "decideSuggestion"].includes(String(workerAction(args).kind)),
      detail: (args) => workerAction(args).thread,
    },
  ],
  edit_followup: on("workspaceChange"),
  hold_followup: on("workspaceChange"),
  delete_followup: on("workspaceChange"),
  prioritize_followup: on("workspaceChange"),
  retry_followup: on("workspaceChange"),
  connect_project: on("workspaceChange"),
  disconnect_project: on("workspaceChange"),
  manage_session: on("workspaceChange"),
  save_project_memory: on("workspaceChange"),
  delete_project_memory: on("workspaceChange"),
  bot_control: [
    {
      topic: "workspaceChange",
      when: (args) => !["list", "get"].includes(String(args.operation ?? "")),
    },
  ],
  model_tiers: [{ topic: "modelTiersChange", when: (args) => args.operation !== "get" }],
  tier_presets: [{ topic: "modelTiersChange", when: (args) => args.operation !== "list" }],
  chrome_pair_revoke: on("profileSync"),
  ticket_commit: on("workspaceChange"),
  delete_archived_sessions: [
    { topic: "sessionsDeleted", detail: (args) => args.sessionIds },
    { topic: "workspaceChange" },
  ],
  save_vault_account: on("vaultChange"),
  archive_vault_account: on("vaultChange"),
  local_vault_action: on("vaultChange"),
  import_env_credentials: on("vaultChange"),
  apply_vault_transfer: on("vaultChange"),
  import_connectors: on("connectorsChange"),
  connector_draft_decide: [
    { topic: "connectorsChange", when: (args) => args.decision === "register" },
    { topic: "vaultChange", when: (args) => args.decision === "register" },
  ],
  provider_save: records("providers"),
  creative_action: [{ topic: "workspaceChange", when: (args) => request(args).op !== "status" }],
  inbox_todo: records("journal", (args) => Boolean(args.draft)),
  inbox_action: [
    {
      topic: "noticeChange",
      detail: (args) => request(args).organization,
      when: (args) =>
        !["list", "sources", "rules", "service", "todoLookup", "draftReply"].includes(
          String(request(args).kind ?? ""),
        ),
    },
  ],
  inbox_reply: [{ topic: "noticeChange", detail: (args) => args.organization ?? args.org }],
  inbox_sync: [{ topic: "noticeChange", detail: (args) => args.organization ?? args.org }],
  inbox_mark: [{ topic: "noticeChange", detail: (args) => args.org }],
  inbox_save: [{ topic: "noticeChange", detail: (args) => (args.source as Args | undefined)?.org }],
  inbox_remove: [{ topic: "noticeChange", detail: (args) => args.org }],
  jobs_control: [
    {
      topic: "workersChange",
      when: (args) => {
        if (workerAction(args).kind !== "worker") return false;
        const kind = String(workerRequest(args).kind ?? "");
        if (kind === "run") return workerInput(args).kind !== "state";
        return !["locations", "status", "read"].includes(kind);
      },
    },
  ],
  save_app_data: [{ topic: "recordsChange", detail: (args) => args.key }],
  mutate_app_record: [{ topic: "recordsChange", detail: (args) => args.key }],
  chrome_link_settings: [{ topic: "settingsChange", when: (args) => Boolean(args.change) }],
  desktop_pet_set: on("settingsChange"),
  artifact_library: [{ topic: "addonsChange", when: (args) => request(args).op === "install" }],
  runner_profile_create: on("runnerProfilesChange"),
  runner_profile_activate: on("runnerProfilesChange"),
  runner_profile_update: on("runnerProfilesChange"),
  runner_profile_logout: on("runnerProfilesChange"),
  runner_profile_delete: on("runnerProfilesChange"),
};

export function commandTopics(command: string, args: Args = {}) {
  return (commandSignals[command] ?? [])
    .filter((row) => !row.when || row.when(args))
    .map((row) => ({ topic: row.topic, detail: row.detail?.(args) }));
}

export function afterCommand(send: SendTopic) {
  return <T>(command: string, args: Args | undefined, pending: Promise<T>): Promise<T> =>
    pending.then((value) => {
      for (const row of commandTopics(command, args)) send(row.topic, row.detail);
      return value;
    });
}
