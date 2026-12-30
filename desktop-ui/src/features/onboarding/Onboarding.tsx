import { PackRow } from "@/components/language-pack-controls";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { clearFailure, notifyFailure } from "@/components/ui/toast";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { displayLanguage, ignoreOptional } from "@/lib/error-text";
import { useHide } from "@/lib/hide-mode";
import { useHostEvent } from "@/lib/host-events";
import { usePacks } from "@/lib/language-packs";
import type { RunnerProfilesStatus } from "@/lib/runner-profiles";
import { signals } from "@/lib/signals";
import { textFor } from "@/lib/translation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { GitDraft } from "../organizations/GitProfileSettings";
import { ChromePicker, ScopedChrome, useTask } from "./ChromeStep";
import { CliInstallGuide } from "./CliInstallGuide";
import { GitStep } from "./GitStep";
import { GuideActions, type GuideStep, GuideStepper } from "./GuideStepper";
import { ProviderCards, providerChoices } from "./ProviderCards";
import { guide } from "./bridge";
import type { EnginesStatus, GuideState, Language, LoginEvent, RunnerId } from "./model";
import { providerName } from "./runner-definitions";

const LANGUAGE_NAMES: Record<Language, string> = { en: "English", ko: "한국어" };
const TEXT_BUTTON = "h-auto p-0 text-[13px] text-foreground underline";

function useGuideState() {
  const [state, setState] = useState<GuideState | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    let revision = 0;
    const refresh = () => {
      revision += 1;
      const at = revision;
      guide.load().then(
        (data) => {
          if (active && at === revision) {
            setState(data);
            setError(null);
            clearFailure("onboarding-load");
          }
        },
        (cause) => {
          if (active && at === revision) {
            setError(cause);
            notifyFailure("onboarding-load", cause, {
              ko: "연결 상태를 불러오지 못했어요.",
              en: "Could not load connection settings.",
            });
          }
        },
      );
    };
    refresh();
    const off = signals.guideChange.on(refresh);
    return () => {
      active = false;
      off();
    };
  }, []);
  return { state, error };
}

function useProviders(active: boolean) {
  const t = useText();
  const hide = useHide();
  type Status = [EnginesStatus | null, RunnerProfilesStatus | null];
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    if (!active || status) return;
    let live = true;
    ignoreOptional(
      Promise.all([guide.engines(), guide.runnerProfiles()]).then((result) => {
        if (live) setStatus(result);
      }),
    );
    return () => {
      live = false;
    };
  }, [active, status]);
  const choices = status ? providerChoices(...status, hide, t) : [];
  return { choices, nodeNotice: status?.[0]?.nodeNotice, reset: () => setStatus(null) };
}

export function BrowserConnections({ organization }: { organization?: string } = {}) {
  const { state, error } = useGuideState();
  if (error != null)
    return (
      <ErrorLine
        error={error}
        failed={{
          ko: "Chrome 연결 상태를 불러오지 못했어요.",
          en: "Could not load Chrome connection settings.",
        }}
      />
    );
  const t = textFor(state?.language ?? displayLanguage());
  if (!state)
    return (
      <output className="text-[13px] text-muted-foreground">{t("Loading…", "불러오는 중…")}</output>
    );
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">{t("Chrome profiles", "Chrome 프로필")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3 px-5">
        {organization ? (
          <ChromePicker key={organization} organization={organization} state={state} />
        ) : (
          <ScopedChrome state={state} />
        )}
      </CardContent>
    </Card>
  );
}

export function Onboarding({
  embedded = false,
  language: shownLanguage = "en",
  button: Action = Button,
  input: CodeInput = Input,
  providerIcon: ProviderIcon,
}: {
  embedded?: boolean;
  language?: Language;
  button?: typeof Button;
  input?: React.ComponentType<
    Pick<React.ComponentProps<"input">, "value" | "onChange" | "placeholder" | "aria-label">
  >;
  providerIcon?: React.ComponentType<{ provider: RunnerId }>;
} = {}) {
  const { state, error } = useGuideState();
  const task = useTask();
  const [git, setGit] = useState({ ready: false, busy: false });
  const [gitOrg, setGitOrg] = useState("");
  const [gitDraft, setGitDraft] = useState<GitDraft>({ open: false, org: "", name: "", email: "" });
  const [missingRunner, setMissingRunner] = useState<RunnerId | null>(null);
  const packs = usePacks();
  const [step, setStep] = useState<GuideStep | null>(null);
  const [selectedRunner, setSelectedRunner] = useState<RunnerId | null>(null);
  const afterAI = state?.language ? 3 : 2;
  const currentStep = step ?? (state?.runner ? afterAI : 1);
  const shouldShowProviders = !!state && !state.guideFinished && currentStep === 1;
  const providers = useProviders(shouldShowProviders);
  const [login, setLogin] = useState<LoginEvent | null>(null);
  const [code, setCode] = useState("");
  const [loginError, setLoginError] = useState<unknown>(null);
  const activeLoginRef = useRef<LoginEvent | null>(null);
  const startingRef = useRef<{ runner: RunnerId; events: LoginEvent[] } | null>(null);

  const connected = providers.choices.filter((choice) => choice.signedIn);
  const allMissing =
    providers.choices.length > 0 && providers.choices.every((choice) => !choice.installed);
  const completeLogin = async (runner: RunnerId) => {
    await guide.recordRunner(runner);
    setSelectedRunner(runner);
    if (!connected.some(({ id }) => id === runner)) providers.reset();
    setStep(2);
    activeLoginRef.current = null;
    setLogin(null);
    setCode("");
    setLoginError(null);
  };

  const applyLoginEvent = useEffectEvent((payload: LoginEvent) => {
    if (payload.state === "succeeded") {
      void attempt(
        () => completeLogin(payload.runner),
        async (cause) => {
          setLoginError(cause);
        },
      );
      return;
    }
    if (payload.state === "cancelled") {
      activeLoginRef.current = null;
      setLogin(null);
      setCode("");
      return;
    }
    if (payload.state === "failed") {
      activeLoginRef.current = null;
      setLogin(null);
      setCode("");
      setLoginError(payload.message || "Sign-in did not complete.");
      return;
    }
    const next = { ...payload, url: payload.url ?? activeLoginRef.current?.url };
    activeLoginRef.current = next;
    setLogin(next);
  });

  useHostEvent("t2e:onboarding-login", (payload) => {
    if (!payload) return;
    if (
      startingRef.current &&
      startingRef.current.runner === payload.runner &&
      !activeLoginRef.current
    ) {
      startingRef.current.events.push(payload);
      return;
    }
    if (activeLoginRef.current?.id === payload.id) applyLoginEvent(payload);
  });

  const selectedLanguage = state?.language ?? shownLanguage;
  const t = textFor(selectedLanguage);
  if (error != null)
    return (
      <ErrorLine
        error={error}
        failed={t("Could not load connection settings.", "연결 상태를 불러오지 못했어요.")}
      />
    );
  if (!state)
    return (
      <output className="text-[13px] text-muted-foreground">{t("Loading…", "불러오는 중…")}</output>
    );

  const runnerName = state.runner ? providerName(state.runner) : "";
  const startSignIn = async (runner: RunnerId) => {
    setLoginError(null);
    setCode("");
    startingRef.current = { runner, events: [] };
    const started = await attempt(
      () => guide.startLogin(runner),
      async (cause) => {
        startingRef.current = null;
        throw cause;
      },
    );
    const buffered = startingRef.current?.events ?? [];
    startingRef.current = null;
    if (started.state === "succeeded" || !started.id) {
      await completeLogin(runner);
      return;
    }
    const initial: LoginEvent = { id: started.id, runner, state: started.state };
    activeLoginRef.current = initial;
    setLogin(initial);
    for (const event of buffered) {
      if (event.id === started.id) applyLoginEvent(event);
    }
  };
  const submitCode = async () => {
    if (!login || !code.trim()) return;
    setLoginError(null);
    await guide.submitCode(login.id, code.trim());
    setCode("");
  };
  const cancelSignIn = async () => {
    if (!login) return;
    setLoginError(null);
    await guide.cancelLogin(login.id);
    activeLoginRef.current = null;
    setLogin(null);
    setCode("");
  };
  const chooseLanguage = async (value: Language) => {
    if (packs.status) await packs.choose(value);
    else await guide.language(value);
    setStep(packs.status && !state.guideFinished ? 3 : null);
    if (!packs.status) signals.language.send(value);
  };
  async function finish() {
    await guide.finish();
  }
  const { guideFinished: finished } = state;
  const saved = connected.find((choice) => choice.id === state.runner);
  const selected = selectedRunner ?? saved?.id ?? connected[0]?.id ?? state.runner;
  const canContinue = connected.some((choice) => choice.id === selected);
  const needsCode = login?.state === "needs_code";
  const isWaitingForBrowser = !!login && !needsCode;
  const canSubmit = needsCode ? !!code.trim() : canContinue;
  const isContinueDisabled = task.busy || isWaitingForBrowser || !canSubmit;
  const paired = Object.values(state.chrome ?? {}).some((profiles) => profiles.length > 0);

  const safeUrl = login?.url && /^https?:\/\//i.test(login.url) ? login.url : undefined;
  const body = (
    <>
      {!finished && <GuideStepper step={currentStep} language={selectedLanguage} />}
      <div className="guide-body">
        {shouldShowProviders && (
          <>
            {providers.nodeNotice && <output>{providers.nodeNotice}</output>}
            <ProviderCards
              choices={providers.choices}
              button={Action}
              providerIcon={ProviderIcon}
              language={selectedLanguage}
              selected={selected}
              busy={login?.runner ?? null}
              disabled={task.busy || !!login}
              onSelect={(choice) => {
                if (choice.signedIn) {
                  setMissingRunner(null);
                  setSelectedRunner(choice.id);
                } else if (!choice.installed) setMissingRunner(choice.id);
                else {
                  setMissingRunner(null);
                  void task.run(() => startSignIn(choice.id));
                }
              }}
            />
            <CliInstallGuide
              language={selectedLanguage}
              runner={missingRunner}
              allMissing={allMissing}
              disabled={task.busy || !!login}
              onRecheck={() => {
                setMissingRunner(null);
                providers.reset();
              }}
            />
            {isWaitingForBrowser && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
                <span>
                  {t(
                    "Finish signing in in your browser to go to the next step.",
                    "브라우저에서 로그인을 마치면 다음 단계로 넘어가요.",
                  )}
                </span>
                {safeUrl && (
                  <Action
                    type="button"
                    variant="link"
                    size="xs"
                    className={TEXT_BUTTON}
                    onClick={() => window.open(safeUrl, "_blank", "noopener,noreferrer")}
                  >
                    {t("Open the link again", "링크 다시 열기")}
                  </Action>
                )}
                <Action
                  type="button"
                  variant="link"
                  size="xs"
                  className={TEXT_BUTTON}
                  disabled={task.busy}
                  onClick={() => task.run(cancelSignIn)}
                >
                  {t("Cancel", "취소")}
                </Action>
              </div>
            )}
            {needsCode && (
              <form
                className="flex items-center gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void task.run(submitCode);
                }}
              >
                <CodeInput
                  aria-label={t("Authorization code", "인증 코드")}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={t(
                    "Authorization code shown in your browser",
                    "브라우저에 표시된 인증 코드",
                  )}
                />
                <Action
                  type="button"
                  variant="link"
                  size="xs"
                  className={TEXT_BUTTON}
                  disabled={task.busy}
                  onClick={() => task.run(cancelSignIn)}
                >
                  {t("Cancel", "취소")}
                </Action>
              </form>
            )}
          </>
        )}
        {(finished || currentStep === 2) && (
          <>
            {finished && <p>{t("Setup complete.", "연결 가이드를 마쳤어요.")}</p>}
            <div className="guide-languages">
              {(["en", "ko"] as const).map((value) => (
                <Action
                  key={value}
                  variant="outline"
                  disabled={task.busy}
                  aria-pressed={!state.languagePack && (state.language ?? shownLanguage) === value}
                  onClick={() => task.run(() => chooseLanguage(value))}
                >
                  {LANGUAGE_NAMES[value]}
                </Action>
              ))}
              {packs.status?.packs.map((pack) => (
                <Action
                  key={pack.code}
                  variant="outline"
                  disabled={task.busy || packs.busy}
                  aria-pressed={packs.active === pack.code}
                  onClick={() => task.run(() => packs.choose(pack.code))}
                >
                  {pack.name}
                </Action>
              ))}
            </div>
            <PackRow controls={packs} guide runner={runnerName} />
          </>
        )}
        {!finished && currentStep > 2 && <PackRow controls={packs} guide later />}
        {!finished && currentStep === 3 && (
          <ScopedChrome state={state} onPaired={(org) => setGitOrg(org)} />
        )}
        {!finished && currentStep === 4 && (
          <GitStep
            language={selectedLanguage}
            organization={gitOrg}
            draft={gitDraft}
            onDraftChange={setGitDraft}
            onStatus={setGit}
          />
        )}
        {task.busy && !login && (
          <output className="text-[13px] text-muted-foreground">
            {t("Working…", "처리 중이에요…")}
          </output>
        )}
        {(task.error != null || loginError != null) && (
          <ErrorLine
            error={loginError ?? task.error}
            failed={t("Could not complete the connection step.", "연결 작업을 마치지 못했어요.")}
          />
        )}
      </div>
      {!finished && (
        <GuideActions
          button={Action}
          step={currentStep}
          language={selectedLanguage}
          busy={task.busy || git.busy}
          disabled={isContinueDisabled}
          paired={paired}
          ready={git.ready}
          go={setStep}
          connect={() => {
            if (needsCode) return task.run(submitCode);
            return selected && task.run(() => completeLogin(selected));
          }}
          onContinueLanguage={() =>
            void task.run(async () => {
              if (!state.language) await guide.language(shownLanguage);
              setStep(3);
            })
          }
          finish={() => task.run(finish)}
        />
      )}
    </>
  );
  if (embedded) return <div className="guide-shell">{body}</div>;
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">{t("Connection guide", "연결 가이드")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3 px-5">{body}</CardContent>
    </Card>
  );
}
