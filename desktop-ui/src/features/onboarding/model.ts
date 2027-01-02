import type { RunnerProfilesStatus } from "@/lib/runner-profiles";
import { type Provider, runnerDefinitions } from "./runner-definitions.ts";

export const runnerChoices = runnerDefinitions.map(({ id, onboardingName }) => ({
  id,
  name: onboardingName,
}));
export type RunnerId = Provider;
export type Language = "en" | "ko";
export type ChromeProfile = { id: string; name: string; account?: string };
export type PairStatus = "paired" | "waiting" | "paused" | "disconnected";
export type PairTicket = { code: string; expiresInSeconds: number; packagePath: string };
export type LoginState =
  | "starting"
  | "waiting_browser"
  | "needs_code"
  | "succeeded"
  | "failed"
  | "cancelled";
export type LoginEvent = {
  id: string;
  runner: RunnerId;
  state: LoginState;
  url?: string;
  message?: string;
};
export type LoginStart = {
  id: string | null;
  state: LoginState;
};
export type EngineStatus = {
  installed: boolean;
  subscription: boolean;
  activeProfileId?: string;
  activeProfileLabel?: string;
  accountHint?: string;
};
export type EnginesStatus = {
  nodeFound: boolean;
  nodeNotice?: string | null;
  claude: EngineStatus;
  codex: EngineStatus;
  gemini: EngineStatus;
};
export type GuideState = {
  runner: RunnerId | null;
  language: Language | null;
  languagePack?: string;
  guideFinished: boolean;
  chrome: Record<string, ChromeProfile[]>;
};
export type GuideHost = {
  read(): Promise<GuideState | null>;
  write(next: GuideState): Promise<void>;
  login(id: RunnerId): Promise<void>;
  startLogin?(id: RunnerId): Promise<LoginStart>;
  submitCode?(id: string, code: string): Promise<void>;
  cancelLogin?(id: string): Promise<void>;
  engines?(): Promise<EnginesStatus | null>;
  runnerProfiles?(): Promise<RunnerProfilesStatus | null>;
  candidates(): Promise<ChromeProfile[]>;
  pairStart(org: string, id: string): Promise<PairTicket>;
  pairStatus(org: string, id: string): Promise<PairStatus>;
  pairRevoke(org: string, id: string): Promise<void>;
};

export function createGuide(host: GuideHost) {
  const load = async (): Promise<GuideState> =>
    (await host.read()) ?? { runner: null, language: null, guideFinished: false, chrome: {} };
  let writes: Promise<unknown> = Promise.resolve();
  const update = (edit: (state: GuideState) => GuideState) => {
    const next = writes.then(async () => {
      const before = await load();
      const after = edit(before);
      if (after !== before) await host.write(after);
      return after;
    });
    writes = next.catch(() => {});
    return next;
  };
  const remove = (state: GuideState, org: string, id: string) => {
    const entries = state.chrome[org] ?? [];
    const profiles = entries.filter((profile) => profile.id !== id);
    if (profiles.length === entries.length) return state;
    const chrome = { ...state.chrome };
    if (profiles.length) chrome[org] = profiles;
    else delete chrome[org];
    return { ...state, chrome };
  };
  return {
    load,
    async connect(id: RunnerId) {
      await host.login(id);
      return update((state) => ({ ...state, runner: id }));
    },
    async startLogin(id: RunnerId): Promise<LoginStart> {
      if (host.startLogin) return host.startLogin(id);
      await host.login(id);
      return { id: null, state: "succeeded" };
    },
    recordRunner(id: RunnerId) {
      return update((state) => ({ ...state, runner: id }));
    },
    submitCode(id: string, code: string) {
      return host.submitCode ? host.submitCode(id, code) : Promise.resolve();
    },
    cancelLogin(id: string) {
      return host.cancelLogin ? host.cancelLogin(id) : Promise.resolve();
    },
    engines() {
      return host.engines ? host.engines() : Promise.resolve(null);
    },
    runnerProfiles: () => host.runnerProfiles?.() ?? Promise.resolve(null),
    language(language: Language) {
      return update((state) => {
        if (!state.runner) throw new Error("Connect an AI subscription first.");
        const { languagePack: _pack, ...base } = state;
        return { ...base, language };
      });
    },
    finish() {
      return update((state) => {
        if (!state.language) throw new Error("Choose a language first.");
        return { ...state, guideFinished: true };
      });
    },
    profiles: () => host.candidates(),
    beginPair: (org: string, profile: ChromeProfile) => host.pairStart(org, profile.id),
    async verifyPair(org: string, profile: ChromeProfile) {
      const status = await host.pairStatus(org, profile.id);
      await update((state) => {
        if (status === "disconnected") return remove(state, org, profile.id);
        if (status !== "paired" && status !== "paused") return state;
        const entries = state.chrome[org] ?? [];
        if (entries.some((entry) => entry.id === profile.id && entry.name === profile.name))
          return state;
        return {
          ...state,
          chrome: {
            ...state.chrome,
            [org]: [...entries.filter((x) => x.id !== profile.id), profile],
          },
        };
      });
      return status;
    },
    async revoke(org: string, profile: ChromeProfile) {
      await host.pairRevoke(org, profile.id);
      return update((state) => remove(state, org, profile.id));
    },
  };
}
