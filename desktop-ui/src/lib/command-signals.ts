export type DataTopic =
  | "workspaceChange"
  | "sessionsDeleted"
  | "recordsChange"
  | "vaultChange"
  | "settingsChange"
  | "connectorsChange"
  | "addonsChange"
  | "runnerProfilesChange";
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

export const commandSignals: Readonly<Record<string, readonly Publish[]>> = {
  edit_followup: on("workspaceChange"),
  hold_followup: on("workspaceChange"),
  delete_followup: on("workspaceChange"),
  prioritize_followup: on("workspaceChange"),
  retry_followup: on("workspaceChange"),
  disconnect_project: on("workspaceChange"),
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
  provider_submit: records("api-jobs"),
  inbox_todo: records("journal", (args) => Boolean(args.draft)),
  save_app_data: [{ topic: "recordsChange", detail: (args) => args.key }],
  mutate_app_record: [{ topic: "recordsChange", detail: (args) => args.key }],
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
