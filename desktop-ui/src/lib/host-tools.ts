import { invoke } from "@tauri-apps/api/core";
import { library } from "../../../src/features/artifacts/client";
import { selectConnectorKey } from "../../../src/features/organizations/connector-keys";
import { readDirectory } from "../../../src/features/organizations/store";
import { ORGS } from "./orgs";

type Args = Record<string, unknown>;
export async function engineCapabilities(args: Args) {
  const runner = String(args.provider);
  const [skills, servers] = await Promise.all([
    invoke<{ name: string; enabled: boolean }[]>("runner_skills", {
      project: args.projectId || null,
      runner,
    }),
    runner === "gemini"
      ? []
      : invoke<{ name: string; status: string; url?: string }[]>("mcp_connections", {
          runner,
          operation: { kind: "list" },
        }),
  ]);
  return {
    commands: skills.map((s) => ({
      name: s.name,
      insert: (runner === "codex" ? "$" : "/") + s.name,
      enabled: s.enabled,
      description: s.name,
      kind: "skill",
    })),
    servers: servers.map((s) => ({
      ...s,
      status: s.status === "login required" ? "needs-auth" : s.status,
      canAuthenticate: !!s.url && s.status !== "disabled",
      tools: [],
    })),
    agents: [],
    note: "설치된 스킬과 등록된 MCP 연결을 표시합니다.",
  };
}

export async function connectorResources(args: Args) {
  const organization = String(args.org);
  const dir = await readDirectory();
  const account = dir.accounts.find(
    (a) =>
      a.id === args.id &&
      !a.archived &&
      (a.owner === organization || a.scope.includes(organization)),
  );
  if (!account || !ORGS.some((o) => o.id === organization))
    throw Error("조회할 계정과 조직을 선택해 주세요.");
  const action = account.service === "oci" ? "oracle" : account.service;
  const items = await library.list({ organization });
  for (const item of items) {
    const manifest = item.bundle.manifest;
    if (
      manifest.provider !== "cloudResources" ||
      !manifest.baseUrl ||
      !manifest.actions?.some((a) => a.id === action)
    )
      continue;
    const key = await selectConnectorKey(item.id, organization, manifest.baseUrl, true);
    if (key.kind !== "ready" || key.id !== account.id) continue;
    const result = await invoke<{ rows: unknown[] }>("run_artifact_action", {
      call: {
        id: item.id,
        revision: item.revision,
        action,
        context: { organization },
        account: key.id,
        body: { scope: account.serviceScope ?? "" },
        requestId: crypto.randomUUID(),
        mode: "ask",
        confirmed: true,
      },
    });
    return { ...result, note: manifest.name, checkedAt: new Date().toISOString() };
  }
  throw Error("이 조직의 리소스 조회 커넥터에 선택한 계정을 연결해 주세요.");
}

export async function sessionServers(args: Args) {
  const thread = args.sessionId;
  if (args.action !== "list") {
    if (
      !["dev", "start"].includes(String(args.id)) ||
      !["stop", "remove"].includes(String(args.action))
    )
      throw Error("개발 서버를 다시 선택해 주세요.");
    return invoke("project_process", { thread, action: { op: args.action, slot: args.id } });
  }
  const state = await invoke<{
    sessions: {
      slot: string;
      running: boolean;
      exitCode: number | null;
      cwd: string;
      output: string;
    }[];
    recipes: Record<string, string>;
  }>("project_process", { thread, action: { op: "status" } });
  return state.sessions
    .filter((s) => s.slot !== "terminal")
    .map((s) => ({
      id: s.slot,
      label: state.recipes[s.slot] || s.slot,
      cwd: s.cwd,
      status: s.running ? "running" : s.exitCode ? "failed" : "stopped",
      ports: [
        ...new Set(
          [...s.output.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d{1,5})\b/g)]
            .map((m) => Number(m[1]))
            .filter((p) => p > 0 && p <= 65535),
        ),
      ],
    }));
}
