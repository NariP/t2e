import { invoke } from "@tauri-apps/api/core";
import { botAction } from "../features/bots/controls";
import { visibleOrganizations, workspaceSnapshot } from "./host-workspace";
import { PROVIDERS } from "./providers";
import { textError } from "./translation.ts";

type Args = Record<string, unknown>;
export async function suggestions(args: Args) {
  const rows = (
    await Promise.all(
      visibleOrganizations().map(({ id }) =>
        botAction<{ id: string; org: string }[]>(id, { kind: "suggestions", operation: "list" }),
      ),
    )
  ).flat();
  if (args.operation === "list") return rows;
  const row = rows.find((r) => r.id === args.id || r.id === `proposal-${args.id}`);
  if (!row)
    throw textError((t) =>
      t("No bot suggestion that can be handled was found.", "처리 가능한 봇 제안을 찾지 못했어요."),
    );
  return botAction(row.org, {
    kind: "suggestions",
    operation: args.operation,
    id: Number(row.id.slice("proposal-".length)),
    patch: args.patch,
  });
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
  if (organizations.size !== 1)
    throw textError((t) =>
      t(
        "Choose the organization of the bots joining the meeting.",
        "회의에 참여할 봇의 조직을 선택해 주세요.",
      ),
    );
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
  const runners: readonly string[] = PROVIDERS;
  if (
    !runners.includes(String(args.first)) ||
    !runners.includes(String(args.second)) ||
    args.first === args.second
  )
    throw textError((t) =>
      t("Choose two different runners.", "서로 다른 두 실행기를 선택해 주세요."),
    );
  const changes = await invoke<{ files: { path: string }[] }>("code_view", {
    projectId: args.projectId,
    what: "changes",
    input: null,
  });
  if (!changes.files.length)
    throw textError((t) =>
      t("There are no changed files to review.", "검토할 변경 파일이 없어요."),
    );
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
  const modelFor = (target: string) => {
    if (args.first === target) return args.firstModel;
    if (args.second === target) return args.secondModel;
    return undefined;
  };
  await invoke("workspace_review", {
    request: {
      thread: id,
      request,
      paths: files.map((f) => f.path),
      first: args.first,
      second: args.second,
      instruction: args.prompt,
      claudeModel: modelFor("claude"),
      codexModel: modelFor("codex"),
      geminiModel: modelFor("gemini"),
    },
  });
  return id;
}
