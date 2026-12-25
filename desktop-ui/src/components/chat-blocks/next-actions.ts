import { attempt, attemptSync } from "@/lib/attempt";
import { refreshBots } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { readStored, writeStoredJson } from "@/lib/stored";
import { call } from "@/lib/workspace";
import { z } from "zod";
import { create } from "zustand";
const label = z.string().trim().min(1).max(80);
const prompt = z.string().trim().min(1).max(20000);
const option = z.discriminatedUnion("type", [
  z.object({ type: z.literal("reply"), label, prompt }),
  z.object({
    type: z.literal("bot_run"),
    label,
    botId: z.string().min(1).max(100),
    projectId: z.string().min(1).max(200),
    prompt,
    sessionId: z.string().min(1).max(100).optional(),
    parentId: z.string().min(1).max(100).optional(),
    tier: z.enum(["design", "build", "review"]).optional(),
  }),
  z.object({
    type: z.literal("open"),
    label,
    panel: z.string().max(40).optional(),
    target: z.string().max(40).optional(),
  }),
]);
export const nextSchema = z.preprocess(
  (value) => (Array.isArray(value) ? { options: value } : value),
  z.object({ exclusive: z.boolean().optional(), options: z.array(option).min(1).max(3) }),
);
export type Option = z.infer<typeof option>;

const record = z.object({
  done: z.array(z.number().int().nonnegative()),
  tasks: z.record(z.string(), z.string()),
  retry: z.array(z.number().int().nonnegative()),
});
type Choice = z.infer<typeof record>;
export function readChoice(storage: string, raw: string): Choice {
  const value: unknown = attemptSync(
    () => JSON.parse(raw || "null"),
    () => null,
  );
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    const task = readStored(`${storage}:task`);
    return { done: [value], tasks: task ? { [value]: task } : {}, retry: [] };
  }
  return record.safeParse(value).data ?? { done: [], tasks: {}, retry: [] };
}

type Action = Exclude<Option, { type: "open" }>;
type Group = {
  action: Action;
  indexes: [number, ...number[]];
  prompts: [string, ...string[]];
  requestId: string;
};
function groups(options: Option[], selected: number[]) {
  const batches: Group[] = [];
  options.forEach((action, index) => {
    if (action.type === "open" || !selected.includes(index)) return;
    const group = batches.find(({ action: other }) => {
      if (action.type === "reply") return other.type === "reply";
      if (!action.sessionId || other.type !== "bot_run") return false;
      return (
        action.sessionId === other.sessionId &&
        action.projectId === other.projectId &&
        action.botId === other.botId
      );
    });
    if (group) {
      group.indexes.push(index);
      group.prompts.push(action.prompt);
    } else
      batches.push({
        action,
        indexes: [index],
        prompts: [action.prompt],
        requestId: crypto.randomUUID(),
      });
  });
  return batches;
}

type Result = { sessionId?: string; waitingForSlot?: boolean };
async function dispatch(sessionId: string, { action, prompts, requestId }: Group): Promise<Result> {
  const prompt =
    prompts.length === 1 ? prompts[0] : prompts.map((text, i) => `${i + 1}. ${text}`).join("\n");
  if (action.type === "reply") {
    await call("submit_followup", {
      sessionId,
      clientMessageId: requestId,
      prompt,
      attachments: [],
      immediate: false,
    });
    return {};
  }
  const { botId, projectId, parentId, tier } = action;
  return call("bot_control", {
    projectId: "",
    operation: "run",
    input: {
      id: botId,
      projectId,
      prompt,
      requestId,
      sessionId: action.sessionId,
      parentId,
      tier,
      waitForSlot: true,
    },
  }).catch((error: unknown) => {
    const message =
      typeof error === "object" && error && "message" in error ? error.message : error;
    if (message === "This bot already has three active assignments.")
      return { waitingForSlot: true };
    throw error;
  });
}

type Progress = { selected: number[]; waiting: boolean };
export const useSending = create<Record<string, Progress | undefined>>(() => ({}));
export async function sendChoices(
  storage: string,
  sessionId: string,
  options: Option[],
  selected: number[],
  previous: Choice,
) {
  if (useSending.getState()[storage] || !selected.length) return "";
  useSending.setState({ [storage]: { selected, waiting: false } });
  const batches = groups(options, selected);
  const choice = { ...previous, retry: previous.retry.length ? previous.retry : selected };
  const errors: string[] = [];
  async function submit(group: Group) {
    const result = await attempt(
      () => dispatch(sessionId, group),
      (error) => {
        errors.push(
          errorMessage(error, {
            en: "Couldn't run the next action.",
            ko: "다음 행동을 실행하지 못했어요.",
          }),
        );
        return null;
      },
    );
    if (!result) return;
    if (result.waitingForSlot) return group;
    choice.done = [...choice.done, ...group.indexes];
    choice.retry = choice.retry.filter((index) => !group.indexes.includes(index));
    if (result.sessionId) choice.tasks = { ...choice.tasks, [group.indexes[0]]: result.sessionId };
    writeStoredJson(storage, choice);
    if (group.action.type === "bot_run") refreshBots();
  }
  try {
    const runs = async (queue: Group[]) => {
      const waiting: Group[] = [];
      for (const group of queue) {
        if (await submit(group)) waiting.push(group);
      }
      return waiting;
    };
    let queue = await runs(batches.filter((group) => group.action.type === "bot_run"));
    const reply = batches.find((group) => group.action.type === "reply");
    if (reply) await submit(reply);
    for (let delay = 1000; queue.length; delay = Math.min(delay * 2, 10000)) {
      useSending.setState({ [storage]: { selected, waiting: true } });
      await new Promise((resolve) => setTimeout(resolve, delay));
      queue = await runs(queue);
    }
    return errors.join(" ");
  } finally {
    const { [storage]: _, ...rest } = useSending.getState();
    useSending.setState(rest, true);
  }
}
