import { invoke } from "@tauri-apps/api/core";
import presets from "../../../src-tauri/declarations/mcp-presets.json" with { type: "json" };
import { formatDecisionAnswer } from "./decision-format.ts";
import { displayLanguage, ignoreOptional } from "./error-text.ts";
import { accountCommand } from "./host-accounts";
import { queueConversation, startConversation } from "./host-chat";
import { council, review, suggestions } from "./host-collaboration";
import { nativeInbox } from "./host-inbox";
import { mobileCommand } from "./host-mobile";
import { listRoutines, routineCommand } from "./host-routines";
import { serviceCommand } from "./host-services";
import { rendererSettings, rendererTierPresets, rendererTiers } from "./host-settings";
import { skillCommand } from "./host-skills";
import { connectorResources, engineCapabilities, sessionServers } from "./host-tools";
import { botOwner, readWorkspace, visibleOrganizations, workspaceSnapshot } from "./host-workspace";
import { noticeLink } from "./inbox-notice-map";
import { ORGS } from "./orgs";
import type { ProviderProfile } from "./provider-profile";
import { gitConfirmText } from "./session-git-format.ts";
import { currentText, textError } from "./translation.ts";
import type { Memory } from "./workspace";
import type { SyncRequest } from "./workspace-sync";

const mutate = (request: Record<string, unknown>) => invoke("workspace_mutate", { request });
export function normalizeRemoteOrganizations(row: {
  organizations?: unknown;
  organization?: unknown;
}) {
  const values = Array.isArray(row.organizations) ? row.organizations : [row.organization];
  const ids = values.filter((id): id is string => typeof id === "string").map((id) => id.trim());
  return [...new Set(ids.filter(Boolean))];
}

function inquiryStatus(state: string) {
  if (state === "running") return "answering";
  return state === "cancelled" ? "cancelled" : "pending";
}

function followupOperation(command: string, args: Record<string, unknown>) {
  switch (command) {
    case "edit_followup":
      return "edit";
    case "hold_followup":
      return args.hold ? "hold" : "release";
    case "delete_followup":
      return "delete";
    case "prioritize_followup":
      return "first";
    default:
      return "retry";
  }
}

export async function hostCommand(command: string, args: Record<string, unknown> = {}) {
  const t = currentText();
  switch (command) {
    case "bot_suggestions":
      return suggestions(args);
    case "list_peers": {
      const orgs = visibleOrganizations()
        .map(({ id }) => id)
        .filter((id) => args.org === "all" || args.org === id);
      if (!orgs.length) return [];
      return invoke<import("./bot-mentions").PeerMentionRow[]>("artifact_library", {
        request: { op: "listPeers", orgs, projectId: args.projectId },
      }).catch(() => []);
    }
    case "today_council":
      return council(args);
    case "mutual_review":
      return review(args);
    case "import_external_session": {
      const links = await invoke<{ thread: string; runner: string }[]>("external_sources", {
        project: args.projectId,
      });
      if (
        !links.some(
          (r) => r.thread === args.remoteId && (!args.provider || r.runner === args.provider),
        )
      )
        throw textError((t) =>
          t("Choose a chat linked to this project.", "이 프로젝트에 연결된 대화를 선택해 주세요."),
        );
      await invoke("sync_external_session", { sessionId: args.remoteId });
      const session = (await workspaceSnapshot()).sessions.find(
        (s) => s.id === args.remoteId && s.projectId === args.projectId,
      );
      if (!session)
        throw textError((t) =>
          t("The linked chat can't be opened.", "연결한 대화를 열 수 없어요."),
        );
      return session;
    }
    case "git_op": {
      const thread = String(args.sessionId);
      const input = args.input as
        | { message?: string; target?: string; upstream?: string }
        | undefined;
      const preview = await invoke<{ token: string; subject: Record<string, unknown> }>(
        "project_git_action",
        {
          thread,
          action: {
            kind: "preview",
            operation: args.operation,
            target: input?.target ?? "",
            message: input?.message ?? "",
            upstream: input?.upstream ?? "",
          },
        },
      );
      if (!window.confirm(gitConfirmText(preview.subject)))
        throw textError((t) => t("The Git action was canceled.", "Git 작업을 취소했어요."));
      const result = await invoke<{ conflict: boolean }>("project_git_action", {
        thread,
        action: { kind: "apply", token: preview.token },
      });
      return { result: result.conflict ? "conflict" : "done" };
    }
    case "provider_save": {
      const p = args.provider as {
        id: string;
        service: string;
        accountId: string;
        label: string;
        model: string;
        org: string;
      };
      if (
        !p.label.trim() ||
        p.label.length > 160 ||
        !p.model.trim() ||
        p.model.length > 160 ||
        !ORGS.some((o) => o.id === p.org)
      )
        throw textError((t) =>
          t(
            "Check the connection name, organization and model.",
            "연결 이름, 조직, 모델을 확인해 주세요.",
          ),
        );
      const catalog =
        await invoke<{ id: string; api?: { auth: { type: string } } }[]>("connector_catalog");
      const api = catalog.find((item) => item.id === p.service)?.api;
      if (!api)
        throw textError((t) => t("Choose a registered service.", "등록된 서비스를 선택해 주세요."));
      if (api.auth.type !== "none") {
        const accounts = (await accountCommand("vault_accounts", { org: p.org })) as {
          id: string;
          service: string;
          archived: boolean;
          hasSecret: boolean;
        }[];
        if (
          !accounts.some(
            (a) =>
              a.id === p.accountId &&
              !a.archived &&
              a.hasSecret &&
              (a.service === p.service ||
                (api.auth.type === "basic" && a.service === "saved-password")),
          )
        )
          throw textError((t) =>
            t(
              "Choose the account to use for this service.",
              "이 서비스에 사용할 계정을 선택해 주세요.",
            ),
          );
      }
      return invoke<ProviderProfile[]>("mutate_app_record", {
        key: "providers",
        id: p.id,
        value: p,
        expected: args.expected ?? null,
      });
    }
    case "session_servers":
      return sessionServers(args);
    case "connector_resources":
      return connectorResources(args);
    case "engine_capabilities":
      return engineCapabilities(args);
    case "inquiry_progress": {
      const rows = await invoke<
        {
          request: string;
          title: string;
          state: string;
          action: string;
          instruction: string;
          expired: boolean;
        }[]
      >("workspace_query", { request: { kind: "relayReceipts", id: args.sessionId } });
      return rows
        .filter((r) => r.action === "ask" && !r.expired && !["done", "failed"].includes(r.state))
        .map((r) => ({
          id: r.request,
          targetTitle: r.title,
          question: r.instruction,
          targetBusy: r.state === "running",
          status: inquiryStatus(r.state),
        }));
    }
    case "subscription_limits": {
      const result = await invoke<{ subscription: unknown }>("usage_refresh_quota", {
        runner: args.provider,
      });
      return result.subscription;
    }
    case "preview_archived_sessions":
      return invoke("archived_preview", { selected: args.sessionIds });
    case "delete_archived_sessions":
      return invoke("archived_clean", { ticket: args.ticket });
    case "edit_followup":
    case "hold_followup":
    case "delete_followup":
    case "prioritize_followup":
    case "retry_followup": {
      const op = followupOperation(command, args);
      const result = await mutate({
        kind: "queueControl",
        thread: args.sessionId,
        id: Number(args.messageId),
        op,
        text: args.prompt ?? "",
        expected: args.expected,
      });
      if (op !== "hold" && op !== "delete")
        ignoreOptional(invoke("workspace_drain", { id: args.sessionId }));
      return result;
    }
    case "submit_followup":
      return queueConversation(args);
    case "session_handoff": {
      const target = await invoke<{
        lastRun?: { runner?: string; model?: string; effort?: string };
      }>("workspace_query", { request: { kind: "thread", id: args.targetId } });
      const options = {
        runner: target.lastRun?.runner ?? "claude",
        model: target.lastRun?.model ?? "",
        effort: target.lastRun?.effort ?? null,
      };
      const value = await mutate({
        kind: "relayMessage",
        source: args.sourceId,
        target: args.targetId,
        action: "forward",
        instruction:
          args.instruction ||
          t("Continue checking the last response.", "마지막 응답을 이어서 확인해 주세요."),
        request: crypto.randomUUID(),
        options,
      });
      await invoke("workspace_drain", { id: args.targetId });
      return value;
    }
    case "answer_work": {
      const answers = args.answers as Record<string, string | string[]> | undefined;
      let answer: string;
      if (String(args.approvalId).startsWith("git-connect:")) {
        answer = args.allow
          ? JSON.stringify({ org: answers?.org, repository: answers?.repository })
          : "deny";
      } else if (String(args.approvalId).startsWith("login-code:")) {
        if (args.allow && typeof answers?.loginCode !== "string")
          throw textError((t) => t("Check the entered value.", "입력값 확인 필요"));
        answer = args.allow ? String(answers?.loginCode) : "@cancel";
      } else answer = formatDecisionAnswer(Boolean(args.allow), answers);
      const result = await mutate({
        kind: "answerDecision",
        thread: args.sessionId,
        id: args.approvalId,
        answer,
      });
      ignoreOptional(invoke("workspace_drain", { id: args.sessionId }));
      return result;
    }
    case "local_vault_status":
    case "local_vault_action":
    case "archive_vault_account":
    case "save_vault_account":
    case "vault_accounts":
      return accountCommand(command, args);
    case "mobile_request":
    case "mobile_frame":
      return mobileCommand(command, args);
    case "list_skills":
    case "create_skill":
    case "save_skill":
    case "read_skill":
      return skillCommand(command, args);
    case "weather_current":
    case "weather_places":
    case "weather_forecast":
      return serviceCommand(command, args);
    case "artifact_action": {
      const item = (args.item as { snapshot?: unknown })?.snapshot;
      if (!item)
        throw textError((t) => t("Refresh the results list.", "결과 목록을 새로고침해 주세요."));
      const files = { project: args.projectId, item };
      if (args.action === "reveal") return invoke("output_reveal", files);
      if (args.action !== "trash")
        throw textError((t) => t("Unknown file action.", "알 수 없는 파일 작업입니다."));
      const ticket = await invoke<string>("output_review", files);
      return invoke("output_trash", { ticket });
    }
    case "workspace_state": {
      return workspaceSnapshot();
    }
    case "remote_status": {
      const s = await invoke<{
        url: string | null;
        devices: {
          id: string;
          name: string;
          organization?: string;
          organizations?: string[];
          writable: boolean;
          expires: number;
        }[];
        pendingCodeId: string | null;
        externalUrl?: string | null;
        externalRestoreOnLaunch?: boolean;
        externalRestoreError?: string | null;
        restoreOnLaunch?: boolean;
        restoreError?: string;
      }>("remote_control", { action: { kind: "status" } });
      return {
        externalEnabled: !!s.externalUrl,
        externalUrl: s.externalUrl ?? null,
        externalRestoreOnLaunch: s.externalRestoreOnLaunch === true,
        externalRestoreError: s.externalRestoreError ?? null,
        enabled: !!s.url,
        restoreOnLaunch: s.restoreOnLaunch === true,
        listening: !!s.url,
        url: s.url,
        localUrl: s.url,
        error: s.restoreError,
        pendingCodeId: s.pendingCodeId,
        devices: s.devices.map((d) => ({
          ...d,
          organizations: normalizeRemoteOrganizations(d),
          projects: [],
          execute: d.writable,
          expired: d.expires <= Date.now() / 1000,
        })),
      };
    }
    case "remote_code": {
      const organizations = normalizeRemoteOrganizations({ organizations: args.organizations });
      if (!organizations.length)
        throw textError((t) =>
          t(
            "Choose at least one organization to connect.",
            "연결할 조직을 하나 이상 선택해 주세요.",
          ),
        );
      return invoke("remote_control", {
        action: { kind: "issue", organizations, writable: args.execute === true },
      });
    }
    case "remote_external_enable":
      return invoke("remote_control", {
        action: { kind: args.enabled ? "externalEnable" : "externalDisable" },
      });
    case "remote_external_restore":
      return invoke("remote_control", {
        action: { kind: "externalRestoreOnLaunch", enabled: args.enabled === true },
      });
    case "remote_enable":
      return invoke("remote_control", { action: { kind: args.enabled ? "enable" : "disable" } });
    case "remote_restore":
      return invoke("remote_control", {
        action: { kind: "restoreOnLaunch", enabled: args.enabled === true },
      });
    case "remote_revoke":
      return invoke("remote_control", { action: { kind: "revoke", id: args.id } });
    case "remote_tailscale": {
      const state = await invoke<{ url: string | null }>("remote_control", {
        action: { kind: args.connect ? "enable" : "status" },
      });
      return { connected: !!state.url };
    }
    case "preview_remove":
      return invoke("remote_control", { action: { kind: "revokePreview", id: args.id } });
    case "inbox_open": {
      const original = await invoke<{ service: string; url: string | null }>("inbox_action", {
        request: { kind: "original", organization: args.org, id: Number(args.id) },
      });
      const url = noticeLink(original.service, original.url);
      if (!url)
        throw textError((t) =>
          t(
            "This notification's source address can't be found.",
            "이 알림의 원문 주소를 확인할 수 없어요.",
          ),
        );
      return invoke("chrome_open_url", { organizationId: args.org, url });
    }
    case "inbox_save": {
      const src = args.source as { org: string; id: string; enabled: boolean };
      return invoke("inbox_action", {
        request: { kind: "sourceEnabled", organization: src.org, id: src.id, enabled: src.enabled },
      });
    }
    case "inbox_todo": {
      const key = { organization: args.org, id: Number(args.id) };
      const draft = args.draft as { title: string; date: string; content: string } | null;
      if (draft)
        await invoke("inbox_action", {
          request: {
            kind: "todo",
            ...key,
            day: draft.date,
            title: draft.title,
            body: draft.content,
          },
        });
      return invoke("inbox_action", { request: { kind: "todoLookup", ...key } });
    }
    case "inbox_remove":
      return invoke("inbox_action", {
        request: { kind: "removeSource", organization: args.org, id: args.id },
      });
    case "mcp_preset_status":
    case "login_mcp_preset": {
      const preset = presets.find((item) => item.id === args.id);
      if (!preset)
        throw textError((t) => t("Choose an MCP preset.", "MCP 프리셋을 선택해 주세요."));
      if (command === "login_mcp_preset") {
        if (typeof args.provider !== "string" || !preset.runners.includes(args.provider))
          throw new Error(preset.unsupportedRunner[displayLanguage()]);
        await invoke("mcp_connections", {
          runner: args.provider,
          operation: { kind: "presetLogin", id: preset.id },
        });
      }
      const results = await Promise.all(
        preset.runners.map(async (runner) => {
          const rows = await invoke<{ status: string }[]>("mcp_connections", {
            runner,
            operation: { kind: "presetStatus", id: preset.id },
          });
          return [runner, (rows[0]?.status ?? "missing").replace(" ", "_")];
        }),
      );
      return Object.fromEntries(results);
    }
    case "bot_route":
      return invoke("workspace_query", {
        request: {
          kind: "leadRoute",
          id: args.sessionId,
          runner: args.provider,
          manual: args.manual === true,
        },
      });
    case "model_tiers":
      return rendererTiers(args.operation, args.input, args);
    case "tier_presets":
      return rendererTierPresets(args);
    case "update_preferences":
      return rendererSettings(args.items);
    case "read_app_data":
      if (args.key === "preferences") return rendererSettings();
      return invoke("read_app_data", args);
    case "list_routines":
      return listRoutines();
    case "save_routine":
    case "remove_routine":
    case "chat_routine":
    case "chat_routine_toggle":
      return routineCommand(command, args);
    case "save_project_memory":
      return mutate({
        kind: "saveMemory",
        space: args.projectId,
        id: args.memoryId ? Number(args.memoryId) : null,
        category: args.kind ?? "note",
        text: [args.title, args.content].filter(Boolean).join("\n"),
      });
    case "delete_project_memory":
      return mutate({ kind: "deleteMemory", space: args.projectId, id: Number(args.memoryId) });
    case "browser_action": {
      const { action: kind, org, tab, url, bounds, hidden } = args;
      if (kind === "external") return invoke("chrome_open_url", { organizationId: org, url });
      if (kind === "hide") return invoke("browser_control", { request: { kind } });
      const request = { kind, org, tab };
      if (kind === "show")
        return invoke("browser_control", {
          request: { ...request, bounds, url, hidden: hidden === true },
        });
      if (kind === "navigate") return invoke("browser_control", { request: { ...request, url } });
      if (kind === "sound")
        return invoke("browser_control", { request: { ...request, on: args.on === true } });
      return invoke("browser_control", { request });
    }
    case "browser_login_accounts": {
      const page = await invoke<{
        ticket: string;
        origin: string;
        accounts: { id: string; label: string }[];
      }>("browser_login", { org: args.org, tab: args.tab, action: { kind: "review" } });
      return {
        url: page.origin,
        ticket: page.ticket,
        accounts: page.accounts.map((a) => ({ ...a, org: args.org, identity: a.label })),
      };
    }
    case "browser_login_fill":
      return invoke("browser_login", {
        org: args.org,
        tab: args.tab,
        action: { kind: "fill", ticket: args.ticket, id: args.accountId },
      });
    case "browser_form_profile": {
      const profile = args.profile;
      return invoke("browser_form", {
        org: args.org,
        action: profile ? { kind: "save", profile } : { kind: "read" },
      });
    }
    case "browser_form_prepare":
      return invoke("browser_form", { org: args.org, action: { kind: "preview", tab: args.tab } });
    case "browser_form_fill":
      return invoke("browser_form", {
        org: args.org,
        action: { kind: "fill", tab: args.tab, ticket: args.ticket, refs: args.refs },
      });
    case "browser_login_spaces":
    case "browser_login_select": {
      const org = ORGS.find((row) => row.id === args.org);
      if (!org || (command === "browser_login_select" && args.space !== org.id))
        throw textError((t) =>
          t("Choose an organization you can use.", "사용할 수 있는 조직을 선택해 주세요."),
        );
      return { selected: org.id, spaces: [{ id: org.id, label: org.name }] };
    }
    case "start_work":
      return startConversation(false, args);
    case "start_assistant":
      return startConversation(true, args);
    case "desktop_pet_set":
      return { enabled: await invoke<boolean>("pet_set", { enabled: args.enabled }) };
    case "desktop_pet_open":
      return invoke("pet_open", { thread: args.sessionId });
    case "desktop_pet_motion":
      return invoke("pet_motion", { motion: args.motion });
    case "desktop_pet_close":
      return invoke("pet_close");
    case "desktop_pet_drag":
      return invoke("pet_drag");
    case "desktop_pet_state": {
      const state = await invoke<{
        enabled: boolean;
        working: number;
        motion?: string;
        waiting: { id: string; org: string; title: string }[];
      }>("pet_status");
      return {
        ...state,
        motion: state.motion ?? (state.working ? "work" : "idle"),
        waiting: state.waiting.map((row) => ({ ...row, sessionId: row.id })),
      };
    }
    case "workspace_sync":
      return readWorkspace(args.request as SyncRequest);
    case "bot_control": {
      const input = args.input as
        | {
            id?: string;
            ids?: string[];
            gateId?: string;
            notice?: number;
            approve?: boolean;
            org?: string;
            organization?: string;
            revision?: number;
            patch?: unknown;
            projectId?: string;
            requestId?: string;
            sessionId?: string;
            prompt?: string;
            query?: string;
            mode?: string;
            dryRun?: boolean;
            keepSoul?: boolean;
            reground?: boolean;
            pruneProjectRunsKeep?: number;
          }
        | undefined;
      if (args.operation === "reorder" && input?.org && input.ids)
        return invoke("today_control", {
          organization: input.org,
          action: {
            kind: "bot",
            operation: { kind: "reorder", ids: input.ids.filter((id) => !/^proposal-/.test(id)) },
          },
        });
      if (args.operation === "chat" && input?.id)
        return invoke("today_control", {
          organization: botOwner(input.id),
          action: { kind: "bot", operation: { kind: "openChat", bot: input.id } },
        });
      if (args.operation === "list")
        return (
          await Promise.all(
            visibleOrganizations().map((org) =>
              invoke<unknown[]>("today_control", {
                organization: org.id,
                action: { kind: "bot", operation: { kind: "dismissedCreations" } },
              }),
            ),
          )
        ).flat();
      const match = /^proposal-([1-9]\d*)$/.exec(input?.id ?? "");
      if (
        match &&
        typeof args.projectId === "string" &&
        ["get", "activate", "dismiss"].includes(String(args.operation))
      )
        return invoke("today_control", {
          organization: botOwner(args.projectId),
          action: {
            kind: "bot",
            operation: {
              kind: "creationCard",
              space: args.projectId,
              proposal: Number(match[1]),
              approve: args.operation === "get" ? null : args.operation === "activate",
              ...(args.operation === "activate" && typeof input?.organization === "string"
                ? { organization: input.organization }
                : {}),
            },
          },
        });
      if (input?.id && !match) {
        const bot = input.id;
        const organization = botOwner(bot);
        const operation = String(args.operation);
        if (operation === "watchAlert") {
          const result = await invoke<{ sessionId: string; queued: boolean }>("today_control", {
            organization,
            action: { kind: "bot", operation: { kind: "watchAlert", bot, notice: input.notice } },
          });
          if (result.queued) await invoke("workspace_drain", { id: result.sessionId });
          return result;
        }
        if (operation === "decideNext" && input.gateId && typeof input.approve === "boolean")
          return invoke("today_control", {
            organization,
            action: {
              kind: "bot",
              operation: { kind: "decideNext", bot, id: input.gateId, approve: input.approve },
            },
          });
        if (operation === "memory")
          return invoke("today_control", {
            organization,
            action: { kind: "bot", operation: { kind: "memoryView", bot } },
          });
        if (operation === "memoryReset")
          return invoke("today_control", {
            organization,
            action: {
              kind: "bot",
              operation: {
                kind: "memoryReset",
                bot,
                mode: input.mode ?? "smart_clean",
                dryRun: input.dryRun ?? false,
                keepSoul: input.keepSoul,
                reground: input.reground ?? false,
                pruneProjectRunsKeep: input.pruneProjectRunsKeep,
              },
            },
          });
        if (operation === "log")
          return invoke("today_control", {
            organization,
            action: {
              kind: "bot",
              operation: { kind: "logList", bot, query: input.query, limit: 50 },
            },
          });
        if (["save", "pause", "activate", "get"].includes(operation))
          return invoke("today_control", {
            organization,
            action: {
              kind: "bot",
              operation: {
                kind: "rendererSettings",
                bot,
                op: operation,
                revision: input.revision,
                patch: input.patch,
              },
            },
          });
        if (operation === "run") {
          if (input.sessionId !== undefined) {
            const task = await invoke<{ sessionId: string; started: boolean }>("workspace_mutate", {
              request: {
                kind: "resumeTask",
                bot,
                project: input.projectId || args.projectId,
                child: input.sessionId,
                text: input.prompt,
                request: input.requestId,
              },
            });
            if (task.started) ignoreOptional(invoke("workspace_drain", { id: task.sessionId }));
            return task;
          }
          const { sessionId } = await invoke<{ sessionId: string }>("today_control", {
            organization,
            action: { kind: "bot", operation: { kind: "openChat", bot } },
          });
          const project = input.projectId || args.projectId;
          const request = input.requestId;
          const details = await invoke<{ definition: { runner?: string } }>("today_control", {
            organization,
            action: { kind: "bot", operation: { kind: "details", bot } },
          });
          const thread =
            project && project !== bot
              ? (
                  await invoke<{ id: string }>("workspace_mutate", {
                    request: {
                      kind: "delegate",
                      from: sessionId,
                      project,
                      text: input.prompt,
                      request,
                    },
                  })
                ).id
              : sessionId;
          await invoke("workspace_run", {
            request: { id: thread, request, text: input.prompt },
            options: { runner: details.definition.runner ?? "claude", model: "", effort: null },
          });
          return { sessionId: thread };
        }
      }
      throw textError((t) => t("This bot action isn't supported.", "지원하지 않는 봇 작업입니다."));
    }
    case "connect_project":
      if (!ORGS.some((org) => org.id === args.org))
        throw textError((t) =>
          t("Choose an organization you can use.", "사용할 수 있는 조직을 선택해 주세요."),
        );
      return mutate({ kind: "connectProject", org: args.org, path: args.path });
    case "disconnect_project":
      return mutate({ kind: "disconnectProject", id: args.projectId });
    case "manage_session":
      if (args.settled === true) return mutate({ kind: "settleTask", id: args.sessionId });
      if (typeof args.archived === "boolean")
        return mutate({ kind: "archiveThread", id: args.sessionId, archived: args.archived });
      if (typeof args.title === "string")
        return mutate({ kind: "rename", id: args.sessionId, title: args.title });
      throw textError((t) =>
        t("Check the chat settings to change.", "변경할 대화 설정을 확인해 주세요."),
      );
    case "project_memories": {
      const rows = await invoke<{ id: number; category: Memory["kind"]; text: string }[]>(
        "workspace_query",
        { request: { kind: "memories", space: args.projectId } },
      );
      return rows.map((row) => ({
        id: String(row.id),
        kind: row.category,
        title: row.text.split("\n")[0],
        content: row.text.split("\n").slice(1).join("\n"),
        projectId: args.projectId,
        sourceSession: null,
        updatedAt: "",
      }));
    }
    case "inbox_state":
      return nativeInbox();
    case "inbox_mark":
      if (typeof args.archived === "boolean")
        return invoke("inbox_action", {
          request: {
            kind: "mark",
            organization: args.org,
            id: Number(args.id),
            action: args.archived ? "archive" : "restore",
          },
        });
      if (typeof args.read === "boolean")
        return invoke("inbox_action", {
          request: {
            kind: "mark",
            organization: args.org,
            id: Number(args.id),
            action: args.read ? "read" : "unread",
          },
        });
      throw textError((t) =>
        t("Check the notification state to change.", "변경할 알림 상태를 확인해 주세요."),
      );
  }
  return invoke(command, args);
}
