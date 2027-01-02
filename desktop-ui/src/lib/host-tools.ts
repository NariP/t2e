import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { resourceServiceIds } from "#notification-declarations";
import { library } from "../features/artifacts/client";
import { selectConnectorKey } from "../features/organizations/connector-keys";
import { readDirectory } from "../features/organizations/store";
import { readServerReply } from "./dev-server-reply";
import { type EngineCommand, mergeEngineCommands } from "./engine-commands";
import { optionalRead } from "./error-text";
import { ORGS } from "./orgs";
import { currentText, textError } from "./translation.ts";

type Args = Record<string, unknown>;
type McpRow = { name: string; status: string; url?: string };
const mcp = (runner: string, operation: Record<string, unknown>) =>
  invoke<McpRow[]>("mcp_connections", { runner, operation });
function checked(runner: string, rows: McpRow[]) {
  return Promise.all(
    rows.map(async (row) => {
      if (!row.url || row.status !== "configured") return row;
      const seen = await optionalRead(
        mcp(runner, { kind: "status", name: row.name, url: row.url }),
        [],
      );
      return seen.find((s) => s.name === row.name) ?? row;
    }),
  );
}
export async function engineCapabilities(args: Args) {
  const runner = String(args.provider);
  const target = { project: args.projectId || null, runner };
  const [skills, commands, servers] = await Promise.all([
    invoke<{ name: string; enabled: boolean }[]>("runner_skills", target),
    invoke<EngineCommand[]>("runner_commands", target),
    runner === "gemini"
      ? []
      : mcp(runner, { kind: "list" }).then((rows) =>
          args.serverStatus ? checked(runner, rows) : rows,
        ),
  ]);
  return {
    commands: mergeEngineCommands(commands, skills, runner),
    servers: servers.map((s) => ({
      ...s,
      status: s.status === "login required" ? "needs-auth" : s.status,
      canAuthenticate: !!s.url && s.status !== "disabled",
      tools: [],
    })),
    agents: [],
    note: toolsNote(),
  };
}

function toolsNote() {
  const t = currentText();
  return t(
    "Shows installed skills and registered MCP connections.",
    "설치된 스킬과 등록된 MCP 연결을 표시합니다.",
  );
}

const resourceResult = z.object({
  rows: z.array(z.object({ id: z.string(), name: z.string(), status: z.string().nullable() })),
});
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
    throw textError((t) =>
      t("Choose the account and organization to look up.", "조회할 계정과 조직을 선택해 주세요."),
    );
  const action = account.service === "oci" ? "oracle" : account.service;
  const items = await library.list({ org: organization });
  for (const item of items) {
    const manifest = item.bundle.manifest;
    if (
      !resourceServiceIds.includes(manifest.service ?? "") ||
      !manifest.baseUrl ||
      !manifest.actions?.some((a) => a.id === action)
    )
      continue;
    const key = await selectConnectorKey(item.id, organization, manifest.baseUrl, true);
    if (key.kind !== "ready" || key.id !== account.id) continue;
    const result = await invoke("run_artifact_action", {
      call: {
        id: item.id,
        revision: item.revision,
        action,
        context: { org: organization },
        account: key.id,
        body: { scope: account.serviceScope ?? "" },
        requestId: crypto.randomUUID(),
        mode: "ask",
        confirmed: true,
      },
    });
    return {
      ...resourceResult.parse(result),
      note: manifest.name,
      checkedAt: new Date().toISOString(),
    };
  }
  throw textError((t) =>
    t(
      "Link the chosen account to this organization's resource lookup connector.",
      "이 조직의 리소스 조회 커넥터에 선택한 계정을 연결해 주세요.",
    ),
  );
}

export async function sessionServers(args: Args) {
  if (!["list", "stop", "remove"].includes(String(args.action)))
    throw textError((t) =>
      t("Choose the development server again.", "개발 서버를 다시 선택해 주세요."),
    );
  const result = await invoke("dev_servers", {
    thread: String(args.sessionId),
    action: String(args.action),
    id: args.action === "list" ? null : String(args.id),
  });
  return readServerReply(String(args.action), result);
}
