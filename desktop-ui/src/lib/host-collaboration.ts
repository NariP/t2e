import { invoke } from "@tauri-apps/api/core";
import { type Details, type Proposal, botAction } from "../features/bots/controls";
import { visibleOrganizations, workspaceSnapshot } from "./host-workspace";

type Args = Record<string, unknown>;
export async function suggestions(args: Args) {
  const rows = (
    await Promise.all(
      visibleOrganizations().map(async (org) =>
        (
          await botAction<Proposal[]>(org.id, { kind: "proposals", dismissed: false })
        ).map((p) => ({ org: org.id, p })),
      ),
    )
  ).flat();
  const fields = [
    ["responsibility", "duty"],
    ["skills", "skills"],
    ["scope", "projects"],
    ["provider", "runner"],
  ] as const;
  const change = async ({ org, p }: (typeof rows)[number]) => {
    if (!p.bot) return {};
    const { definition } = await botAction<Details>(org, { kind: "details", bot: p.bot });
    const [field, key] =
      fields.find(
        ([, key]) => JSON.stringify(p.definition[key]) !== JSON.stringify(definition[key]),
      ) ?? [];
    return {
      kind: "bot-change",
      summary: p.reason || p.definition.duty,
      ...(field && key ? { field, value: p.definition[key] } : {}),
    };
  };
  const card = async (row: (typeof rows)[number]) => ({
    id: `proposal-${row.p.id}`,
    org: row.org,
    kind: "bot",
    title: row.p.definition.name,
    summary: row.p.definition.duty,
    projectIds: row.p.definition.projects,
    botId: row.p.bot ?? undefined,
    status: "new",
    evidence: [],
    ...(await change(row)),
  });
  if (args.operation === "list") return Promise.all(rows.map(card));
  const row = rows.find((r) => `proposal-${r.p.id}` === args.id || String(r.p.id) === args.id);
  if (!row) throw Error("처리 가능한 봇 제안을 찾지 못했어요.");
  const { org, p } = row;
  if (args.operation === "draft")
    return { kind: "bot", name: p.definition.name, responsibility: p.definition.duty };
  if (args.operation !== "accept" && args.operation !== "dismiss")
    throw Error("지원하지 않는 봇 제안 작업이에요.");
  const patch = args.patch as { name?: string; responsibility?: string } | undefined;
  const result = await botAction<{ bot?: string }>(org, {
    kind: "decide",
    proposal: p.id,
    approve: args.operation === "accept",
    edited: patch
      ? {
          ...p.definition,
          name: patch.name ?? p.definition.name,
          duty: patch.responsibility ?? p.definition.duty,
        }
      : null,
  });
  return { result: { bot: result.bot ? { id: result.bot } : undefined } };
}
export async function council(args: Args) {
  const text = String(args.prompt);
  const { bots, sessions } = await workspaceSnapshot();
  const organizations = new Set(
    bots
      .filter(
        (b) =>
          b.status === "active" &&
          [`@${b.name}`, `@{${b.name}}`].some((tag) =>
            text
              .split(tag)
              .some(
                (prefix, i, parts) =>
                  i < parts.length - 1 &&
                  (!prefix || /\s$/u.test(prefix)) &&
                  !/^[\p{L}\p{N}_]/u.test(parts[i + 1] ?? ""),
              ),
          ),
      )
      .flatMap((b) => (b.scope.kind === "orgs" ? b.scope.orgs : []))
      .filter((org) => args.org === "all" || org === args.org),
  );
  if (!organizations.size) return { council: false };
  if (organizations.size !== 1) throw Error("회의에 참여할 봇의 조직을 선택해 주세요.");
  const [organization] = organizations;
  const space = `today:${organization}`;
  const request = String(args.clientMessageId);
  const existing = sessions.find((s) => s.id === args.sessionId && s.projectId === space);
  const thread =
    existing?.id ??
    (
      await invoke<{ id: string }>("workspace_mutate", {
        request: { kind: "submissionThread", space, request, title: text.slice(0, 80) },
      })
    ).id;
  await invoke("today_dialogue", {
    request: { kind: "meeting", organization, thread, request, language: "ko", text },
    options: { runner: args.provider ?? "claude", model: args.model ?? "", effort: null },
  });
  return { council: true, sessionId: thread };
}
export async function review(args: Args) {
  if (
    !["claude", "codex"].includes(String(args.first)) ||
    !["claude", "codex"].includes(String(args.second)) ||
    args.first === args.second
  )
    throw Error("서로 다른 두 실행기를 선택해 주세요.");
  const changes = await invoke<{ files: { path: string }[] }>("code_view", {
    projectId: args.projectId,
    what: "changes",
    input: null,
  });
  if (!changes.files.length) throw Error("검토할 변경 파일이 없어요.");
  const request = crypto.randomUUID();
  const { id } = await invoke<{ id: string }>("workspace_mutate", {
    request: {
      kind: "submissionThread",
      space: args.projectId,
      request,
      title: String(args.prompt).slice(0, 80),
    },
  });
  const files = await invoke<{ path: string }[]>("project_git", {
    thread: id,
    action: "changes",
    path: null,
  });
  await invoke("workspace_review", {
    request: {
      thread: id,
      request,
      paths: files.map((f) => f.path),
      first: args.first,
      instruction: args.prompt,
      claudeModel: args.first === "claude" ? args.firstModel : args.secondModel,
      codexModel: args.first === "codex" ? args.firstModel : args.secondModel,
    },
  });
  return id;
}
