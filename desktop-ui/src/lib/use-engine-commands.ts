import { useEffect, useState } from "react";
import { engineCommandCache as cache } from "./engine-command-cache";
import type { EngineCommand } from "./engine-commands";
import { currentText } from "./translation.ts";
import { call, nativeWorkspace } from "./workspace";
const pending = new Map<string, Promise<EngineCommand[]>>();
export function useEngineCommands(
  provider: string,
  projectId: string | undefined,
  enabled: boolean,
) {
  const key = `${provider}:${projectId || ""}`;
  const [state, setState] = useState<{
    key: string;
    version: number;
    commands: EngineCommand[];
    error: string;
  }>({ key: "", version: 0, commands: [], error: "" });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled || !nativeWorkspace || !projectId) return;
    let live = true;
    const saved = cache.get(key);
    const fresh = saved && Date.now() - saved.at < 60000 ? saved.commands : null;
    let request = fresh ? Promise.resolve(fresh) : pending.get(key);
    if (!request) {
      request = call("engine_capabilities", { provider, projectId })
        .then((c) => {
          const commands = c.commands.filter((x) => x.enabled);
          cache.set(key, { at: Date.now(), commands });
          return commands;
        })
        .finally(() => pending.delete(key));
      pending.set(key, request);
    }
    void request
      .then((commands) => {
        if (live) setState({ key, version, commands, error: "" });
      })
      .catch(() => {
        if (!live) return;
        const t = currentText();
        const error = t("Couldn't load the skill list.", "스킬 목록을 불러오지 못했어요.");
        setState({ key, version, commands: [], error });
      });
    return () => {
      live = false;
    };
  }, [key, provider, projectId, enabled, version]);
  const mine = state.key === key && state.version === version;
  return {
    commands: mine ? state.commands : [],
    error: mine ? state.error : "",
    loading: !mine && enabled && !!projectId && nativeWorkspace,
    retry: () => {
      cache.delete(key);
      setVersion((v) => v + 1);
    },
  };
}
