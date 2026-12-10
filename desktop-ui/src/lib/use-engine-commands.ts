import { useEffect, useState } from "react";
import type { EngineCommand } from "./engine-commands";
import { call, nativeWorkspace } from "./workspace";
type Catalog = { commands: EngineCommand[] };
const cache = new Map<string, { at: number; commands: EngineCommand[] }>();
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
      request = call<Catalog>("engine_capabilities", { provider, projectId })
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
        if (live) setState({ key, version, commands: [], error: "스킬 목록을 불러오지 못했어요." });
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
