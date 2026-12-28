import { invoke } from "@tauri-apps/api/core";
import { cachedSkills } from "./engine-command-cache";
import { errorText } from "./error-text";
import { ORGS } from "./orgs";
import { isProvider } from "./providers";
import lists from "./recognition.json" with { type: "json" };
import { terms } from "./recognition.ts";
import { publishOnSuccess, signals } from "./signals";
import { taggedSkills } from "./skill-tags";
import { currentText, textError } from "./translation.ts";
const suggestion = new RegExp(String.raw`^${terms("suggestions")}\s*#(\d+)$`, "iu");
const briefing = new RegExp(`^${terms("briefings")}$`, "iu");
const englishBriefings = lists.briefings.en;

export async function lastChatModel(id: string) {
  const { lastRun } = await invoke<{
    lastRun?: {
      runner: string;
      model: string;
      effort?: string | null;
      customProviderId?: string;
      customProfileId?: string;
      enableCodeMode?: boolean;
    } | null;
  }>("workspace_query", { request: { kind: "thread", id } });
  return lastRun;
}

function conversationSpace(assistant: boolean, args: Record<string, unknown>) {
  if (!assistant) return args.projectId;
  return args.org === "all" ? "today" : `today:${args.org}`;
}

function threadPermission(mode: unknown) {
  if (mode === "bypass") return "allow";
  return mode === "ask" ? "ask" : "risky";
}

export async function startConversation(assistant: boolean, args: Record<string, unknown>) {
  const runner = args.provider;
  const t = currentText();
  const files = Array.isArray(args.attachments) && args.attachments.length > 0;
  const text =
    typeof args.prompt === "string" && !args.prompt.trim() && files
      ? t("Check the attachments.", "첨부 파일을 확인해 주세요.")
      : args.prompt;
  const request = args.clientMessageId;
  if (
    !isProvider(runner) ||
    typeof text !== "string" ||
    !text.trim() ||
    typeof request !== "string"
  )
    throw textError((t) => t("Check the chat request.", "대화 요청을 확인해 주세요."));
  if (assistant && args.org !== "all" && !ORGS.some((o) => o.id === args.org))
    throw textError((t) =>
      t("Choose an organization you can use.", "사용할 수 있는 조직을 선택해 주세요."),
    );
  const space = conversationSpace(assistant, args);
  const id =
    typeof args.sessionId === "string"
      ? args.sessionId
      : (
          await invoke<{ id: string }>("workspace_mutate", {
            request: { kind: "submissionThread", space, request, title: text.trim().slice(0, 80) },
          })
        ).id;
  if (assistant && !files) {
    const prompt = text.trim();
    const choice = suggestion.exec(prompt);
    if (choice) {
      const selection = {
        organization: args.org,
        action: { kind: "selectSuggestion", thread: id, selector: `#${choice[1]}` },
      };
      await publishOnSuccess("today_control", selection, invoke("today_control", selection));
      return id;
    }
    if (!args.customProviderId && briefing.test(prompt)) {
      await invoke("today_dialogue", {
        request: {
          thread: id,
          organization: args.org,
          request,
          language:
            !prompt.startsWith("/") && englishBriefings.includes(prompt.toLowerCase())
              ? "en"
              : "ko",
          kind: "briefing",
          text,
        },
        options: { runner, model: "", effort: null },
      });
      return id;
    }
  }
  const mode = threadPermission(args.permissionMode);
  await invoke("workspace_mutate", { request: { kind: "permission", id, mode } });
  const attachments = await selectedFiles(id, args.attachments);
  const skills = taggedSkills(text, cachedSkills(runner));
  await invoke("workspace_run", {
    ...(args.manualRunner === true && { manualRunner: true }),
    request: { id, text, request },
    options: {
      runner,
      model: args.model ?? "",
      effort: args.effort || null,
      attachments,
      ...(skills.length > 0 && { skills }),
      ...(typeof args.customProviderId === "string" && { customProviderId: args.customProviderId }),
      ...(typeof args.customProfileId === "string" && { customProfileId: args.customProfileId }),
      ...(typeof args.enableCodeMode === "boolean" && { enableCodeMode: args.enableCodeMode }),
    },
  });
  return id;
}
export async function queueConversation(args: Record<string, unknown>) {
  const id = args.sessionId;
  if (
    typeof id !== "string" ||
    typeof args.clientMessageId !== "string" ||
    typeof args.prompt !== "string"
  )
    throw textError((t) => t("Check the waiting message.", "대기 메시지를 확인해 주세요."));
  const attachments = await selectedFiles(id, args.attachments);
  const skills = taggedSkills(
    args.prompt,
    cachedSkills(isProvider(args.provider) ? args.provider : undefined),
  );
  await invoke("workspace_mutate", {
    request: {
      kind: "queueSubmission",
      thread: id,
      request: args.clientMessageId,
      text: args.prompt,
      first: args.immediate === true,
      ...(isProvider(args.provider) && {
        provider: args.provider,
        manualRunner: args.manualRunner === true,
      }),
      attachments,
      ...(skills.length > 0 && { skills }),
    },
  });
  await invoke("workspace_drain", { id }).catch((cause) => {
    const t = currentText();
    const message = t(
      "The message was queued, but its run status couldn't be checked.",
      "메시지를 대기열에 저장했지만 실행 상태를 확인하지 못했어요.",
    );
    signals.warning.send({ message, detail: errorText(cause, message).detail });
  });
  return id;
}

async function selectedFiles(id: string, files: unknown) {
  const attachments: { name: string; digest: string }[] = [];
  if (Array.isArray(files) && files.length) {
    const { transfer } = await import("../features/storage/transfer");
    for (const attachment of files) {
      if (
        typeof attachment.name !== "string" ||
        typeof attachment.dataUrl !== "string" ||
        !/^data:[^,]*;base64,/.test(attachment.dataUrl)
      )
        throw textError((t) => t("Check the attachments.", "첨부 파일을 확인해 주세요."));
      const bytes = Uint8Array.from(
        atob(attachment.dataUrl.slice(attachment.dataUrl.indexOf(",") + 1)),
        (character) => character.charCodeAt(0),
      );
      const selected = await transfer(id, new File([bytes], attachment.name));
      const file = selected
        .slice()
        .reverse()
        .find((f) => f.name === attachment.name);
      if (!file)
        throw textError((t) =>
          t("The attached file couldn't be saved.", "첨부 파일을 저장하지 못했어요."),
        );
      attachments.push(file);
    }
  }
  return attachments;
}
