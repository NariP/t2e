import { ignoreOptional } from "@/lib/error-text";
import { type TierTable, modelLabel, taskModel } from "@/lib/model-tiers";
import { type Provider, providerName } from "@/lib/providers";
import type { Session } from "@/lib/workspace";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
let cached: TierTable | null = null;
export function useLeadLabel(
  session: Session | undefined,
  provider?: Provider,
): string | undefined {
  const [table, setTable] = useState<TierTable | null>(cached);
  useEffect(() => {
    if (cached || !nativeWorkspace) return;
    ignoreOptional(
      call<TierTable>("model_tiers", { operation: "get" }).then((t) => {
        cached = t;
        setTable(t);
      }),
    );
  }, []);
  if (!session || session.kind !== "bot-chat") return undefined;
  const chosen = provider ?? session.provider;
  const cell = table?.lead?.[chosen];
  const ran = chosen === session.provider ? taskModel(session) : undefined;
  const model = cell ? cell.model || undefined : ran?.model;
  const effort = cell ? cell.effort || undefined : ran?.effort;
  return `지휘 · ${model ? modelLabel(model) : `${providerName(chosen)} 기본 모델`}${effort ? ` ${effort}` : ""}`;
}
