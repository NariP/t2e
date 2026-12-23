import { useEffect, useState } from "react";
import { ignoreOptional } from "./error-text";
import { modelLabel } from "./model-tiers";
import { type Provider, isProvider, providerName } from "./providers";
import { signals } from "./signals";
import { useStored } from "./stored";
import { type PermissionMode, type Session, call, nativeWorkspace } from "./workspace";

type Answer = { runner: Provider; model: string; effort: string | null };
export type BotRoute = {
  botId: string;
  provider: Provider;
  pinned: boolean;
  label: string;
  permission: PermissionMode;
  send: { provider: Provider; manualRunner: boolean; model: ""; effort: "" };
  choose: (provider: Provider) => void;
  reset: () => void;
};

const isSameModel = (ran: string, next: string) =>
  ran === next || ran.split("-").includes(next) || ran.startsWith(`${next}-`);

function leadLabel(provider: Provider, answer?: Answer, writing?: string | null) {
  const model = answer?.model ? modelLabel(answer.model) : `${providerName(provider)} 기본 모델`;
  if (writing && answer?.model && !isSameModel(writing, answer.model))
    return `지금 ${modelLabel(writing)} → 다음부터 ${model}`;
  return `지휘 · ${model}${answer?.effort ? ` ${answer.effort}` : ""}`;
}

export function useBotRoute(
  session:
    | Pick<Session, "id" | "provider" | "status" | "kind" | "permissionMode" | "runModel" | "botId">
    | undefined,
): BotRoute | undefined {
  const id = session?.kind === "bot-chat" ? session.id : "";
  const last = session?.provider ?? "claude";
  const [saved, save] = useStored(`t2e.bot-runner.${id}`);
  const choice = id && isProvider(saved) ? saved : undefined;
  const runner = choice ?? last;
  const manual = !!choice;
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((value) => value + 1);
  signals.modelTiersChange.useOn(refresh);
  signals.runnerProfilesChange.useOn(refresh);
  signals.settingsChange.useOn(refresh);
  const key = JSON.stringify([id, runner, manual]);
  const read = `${session?.status}:${version}`;
  const [state, setState] = useState<{ key: string; read: string; answer: Answer }>();
  useEffect(() => {
    if (!id || !nativeWorkspace) return;
    let live = true;
    ignoreOptional(
      call("bot_route", { sessionId: id, provider: runner, manual }).then((answer) => {
        if (live) setState({ key, read, answer });
      }),
    );
    return () => {
      live = false;
    };
  }, [id, key, runner, manual, read]);
  if (!id) return undefined;
  const answer = state?.key === key ? state.answer : undefined;
  const provider = choice ?? answer?.runner ?? last;
  return {
    botId: session?.botId ?? "",
    provider,
    pinned: manual,
    label: leadLabel(provider, answer, session?.status === "running" ? session.runModel : null),
    permission: session?.permissionMode === "ask" ? "ask" : "guarded",
    send: { provider: runner, manualRunner: manual, model: "", effort: "" },
    choose: (next) => save(next),
    reset: () => save(null),
  };
}
