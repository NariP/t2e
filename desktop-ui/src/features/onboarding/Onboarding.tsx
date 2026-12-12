import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { clearFailure, notifyFailure } from "@/components/ui/toast";
import { type Copy, errorMessage, ignoreOptional } from "@/lib/error-text";
import { useHostEvent } from "@/lib/host-events";
import { signals } from "@/lib/signals";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { attempt } from "../attempt";
import { useDirectory } from "../organizations/store";
import { type GuideStep, GuideStepper } from "./GuideStepper";
import { guide } from "./bridge";
import {
  type ChromeProfile,
  type EnginesStatus,
  type GuideState,
  type Language,
  type LoginEvent,
  type LoginState,
  type PairTicket,
  type RunnerId,
  runnerChoices,
} from "./model";

function useGuideState() {
  const [state, setState] = useState<GuideState | null>(null);
  const [engines, setEngines] = useState<EnginesStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const refreshEngines = useCallback(async () => {
    setEngines(await guide.engines());
  }, []);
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
    ignoreOptional(
      guide.engines().then((status) => {
        if (active) setEngines(status);
      }),
    );
    const off = signals.guideChange.on(refresh);
    return () => {
      active = false;
      off();
    };
  }, []);
  return { state, engines, error, refreshEngines };
}

function useTask(failureId: string, fallback: Copy) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const running = useRef(false);
  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    clearFailure(failureId);
    await attempt(
      task,
      async (cause) => {
        setError(cause);
        notifyFailure(failureId, cause, fallback);
      },
      async () => {
        running.current = false;
        setBusy(false);
      },
    );
  }
  return { busy, error, run };
}

type PendingPair = { organization: string; profile: ChromeProfile; ticket: PairTicket };

function ChromePicker({
  organization,
  state,
  autoOpen = false,
  finish,
}: { organization: string; state: GuideState; autoOpen?: boolean; finish?: () => Promise<void> }) {
  const ko = state.language === "ko";
  const [candidates, setCandidates] = useState<ChromeProfile[] | null>(null);
  const [pending, setPending] = useState<PendingPair | null>(null);
  const [notice, setNotice] = useState("");
  const task = useTask("onboarding-chrome", {
    ko: "Chrome 프로필을 연결하지 못했어요.",
    en: "Could not complete Chrome pairing.",
  });
  const profiles = state.chrome[organization] ?? [];
  const open = useCallback(async () => {
    setCandidates(await guide.profiles());
    setNotice("");
  }, []);
  useEffect(() => {
    if (!autoOpen) return;
    let active = true;
    guide.profiles().then(
      (list) => {
        if (active) setCandidates(list);
      },
      (cause) => {
        if (active) {
          const failed = {
            ko: "Chrome 프로필을 찾지 못했어요.",
            en: "Could not list Chrome profiles.",
          };
          setNotice(errorMessage(cause, failed, state.language ?? "en"));
          notifyFailure("onboarding-chrome-profiles", cause, failed);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [autoOpen, state.language]);
  return (
    <div>
      {profiles.length === 0 ? (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {ko ? "연결된 Chrome 프로필이 없어요." : "No Chrome profiles connected."}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5 text-[13px]">
          {profiles.map((profile) => (
            <li key={profile.id}>
              {profile.name}{" "}
              <Button
                variant="outline"
                disabled={task.busy}
                onClick={() =>
                  task.run(async () => {
                    await guide.revoke(organization, profile);
                  })
                }
              >
                {ko ? "연결 해제" : "Disconnect"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!pending && candidates === null && (
        <Button disabled={task.busy} onClick={() => task.run(open)}>
          {ko ? "Chrome 프로필 연결" : "Connect a Chrome profile"}
        </Button>
      )}
      {!pending && candidates !== null && (
        <div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {ko ? "연결할 Chrome 프로필을 고르세요." : "Choose a Chrome profile to pair."}
          </p>
          {!candidates.length && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko
                ? "이 Mac에서 Chrome 프로필을 찾지 못했어요. Chrome에서 프로필을 만든 뒤 다시 열어 주세요."
                : "No profiles found on this Mac. Create a profile in Chrome and try again."}
            </p>
          )}
          {candidates
            .filter((candidate) => !profiles.some((item) => item.id === candidate.id))
            .map((profile) => (
              <Button
                key={profile.id}
                disabled={task.busy}
                onClick={() =>
                  task.run(async () => {
                    const ticket = await guide.beginPair(organization, profile);
                    setPending({ organization, profile, ticket });
                  })
                }
              >
                {profile.name}
              </Button>
            ))}
          <Button
            variant="outline"
            disabled={task.busy}
            onClick={() => {
              setCandidates(null);
              setNotice("");
            }}
          >
            {ko ? "취소" : "Cancel"}
          </Button>
        </div>
      )}
      {pending && (
        <div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {ko
              ? `${pending.profile.name}에서 티투이 확장을 열고 코드를 입력하세요.`
              : `Open the T2E extension in ${pending.profile.name} and enter this code.`}
          </p>
          <output className="text-[13px] text-muted-foreground">{pending.ticket.code}</output>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {ko
              ? `유효 시간 ${pending.ticket.expiresInSeconds}초`
              : `Valid for ${pending.ticket.expiresInSeconds} seconds.`}
          </p>
          <details>
            <summary>{ko ? "확장 설치" : "Install the extension"}</summary>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko
                ? "압축 파일이면 먼저 풀고, Chrome 확장 관리 화면에서 개발자 모드를 켜고 압축해제된 확장 프로그램을 로드하세요."
                : "Extract the package if zipped, enable Developer mode in Chrome Extensions, then choose Load unpacked."}
            </p>
            <code>{pending.ticket.packagePath}</code>
          </details>
          <Button
            disabled={task.busy}
            onClick={() =>
              task.run(async () => {
                const status = await guide.verifyPair(pending.organization, pending.profile);
                if (status === "paired" || status === "paused") {
                  setCandidates(null);
                  setPending(null);
                  setNotice("");
                  if (finish) await finish();
                } else if (status === "disconnected") {
                  setPending(null);
                  setNotice(
                    ko
                      ? "코드가 만료됐어요. 프로필을 다시 선택해 주세요."
                      : "The code expired. Select the profile to try again.",
                  );
                } else
                  setNotice(
                    ko
                      ? "확장에서 코드 입력을 기다리고 있어요."
                      : "Waiting for the code in the extension.",
                  );
              })
            }
          >
            {ko ? "연결 확인" : "Check connection"}
          </Button>
          <Button
            variant="outline"
            disabled={task.busy}
            onClick={() =>
              task.run(async () => {
                await guide.revoke(pending.organization, pending.profile);
                setPending(null);
                setCandidates(null);
                setNotice("");
              })
            }
          >
            {ko ? "취소" : "Cancel"}
          </Button>
        </div>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
      {task.error != null && (
        <ErrorLine
          error={task.error}
          failed={ko ? "Chrome 연결을 마치지 못했어요." : "Could not complete Chrome pairing."}
        />
      )}
    </div>
  );
}

function ScopedChrome({
  state,
  autoOpen,
  finish,
}: { state: GuideState; autoOpen?: boolean; finish?: () => Promise<void> }) {
  const { directory, error } = useDirectory();
  const [selection, setSelection] = useState("");
  const ko = state.language === "ko";
  if (error)
    return (
      <ErrorLine
        error={error}
        failed={ko ? "조직 목록을 불러오지 못했어요." : "Could not load organizations."}
      />
    );
  if (!directory)
    return (
      <output className="text-[13px] text-muted-foreground">
        {ko ? "조직 불러오는 중…" : "Loading organizations…"}
      </output>
    );
  const selected = directory.organizations.some((org) => org.id === selection) ? selection : "";
  const current =
    directory.current ??
    (directory.organizations.length === 1
      ? (directory.organizations[0]?.id ?? selected)
      : selected);
  return (
    <div>
      {!directory.current && directory.organizations.length > 1 && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {ko ? "조직" : "Organization"}{" "}
          <Select
            label={ko ? "조직" : "Organization"}
            value={current}
            onValueChange={setSelection}
            options={[
              { value: "", label: ko ? "조직 선택" : "Choose an organization" },
              ...directory.organizations.map((org) => ({ value: org.id, label: org.name })),
            ]}
          />
        </Label>
      )}
      {current && (
        <ChromePicker
          key={current}
          organization={current}
          state={state}
          autoOpen={autoOpen}
          finish={finish}
        />
      )}
    </div>
  );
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
  if (!state) return <output className="text-[13px] text-muted-foreground">Loading…</output>;
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">
          {state.language === "ko" ? "Chrome 프로필" : "Chrome profiles"}
        </CardTitle>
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
  language: displayLanguage = "en",
  button: Action = Button,
  input: CodeInput = Input,
  providerIcon: ProviderIcon,
}: {
  embedded?: boolean;
  language?: Language;
  button?: typeof Button;
  input?: React.ComponentType<
    Pick<React.ComponentProps<"input">, "value" | "onChange" | "placeholder">
  >;
  providerIcon?: React.ComponentType<{ provider: RunnerId }>;
} = {}) {
  const { state, engines, error, refreshEngines } = useGuideState();
  const task = useTask("onboarding-action", {
    ko: "연결 작업을 마치지 못했어요.",
    en: "Could not complete the connection step.",
  });
  const [step, setStep] = useState<GuideStep | null>(null);
  const [login, setLogin] = useState<LoginEvent | null>(null);
  const [code, setCode] = useState("");
  const [loginError, setLoginError] = useState<unknown>(null);
  const activeLoginRef = useRef<LoginEvent | null>(null);
  const startingRef = useRef<{ runner: RunnerId; events: LoginEvent[] } | null>(null);

  const completeLogin = useCallback(
    async (runner: RunnerId) => {
      await guide.recordRunner(runner);
      setStep(2);
      activeLoginRef.current = null;
      setLogin(null);
      setCode("");
      setLoginError(null);
      clearFailure("onboarding-login");
      ignoreOptional(refreshEngines());
    },
    [refreshEngines],
  );

  const applyLoginEvent = useEffectEvent((payload: LoginEvent) => {
    if (payload.state === "succeeded") {
      void attempt(
        () => completeLogin(payload.runner),
        async (cause) => {
          setLoginError(cause);
          notifyFailure("onboarding-login", cause, {
            ko: "AI 연결 상태를 저장하지 못했어요.",
            en: "Could not save the AI connection.",
          });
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
      const cause = payload.message || "Sign-in did not complete.";
      setLoginError(cause);
      notifyFailure("onboarding-login", cause, {
        ko: "AI 구독에 로그인하지 못했어요.",
        en: "Could not sign in to the AI subscription.",
      });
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

  if (error != null)
    return (
      <ErrorLine
        error={error}
        failed={
          displayLanguage === "ko"
            ? "연결 상태를 불러오지 못했어요."
            : "Could not load connection settings."
        }
      />
    );
  if (!state)
    return (
      <output className="text-[13px] text-muted-foreground">
        {displayLanguage === "ko" ? "불러오는 중…" : "Loading…"}
      </output>
    );
  const ko = (state.language ?? displayLanguage) === "ko";
  const runnerName = runnerChoices.find((item) => item.id === state.runner)?.name;
  const startSignIn = async (runner: RunnerId) => {
    setLoginError(null);
    clearFailure("onboarding-login");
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
  const language = async (value: Language) => {
    await guide.language(value);
    setStep(null);
    signals.language.send(value);
  };
  const finish = async () => {
    await guide.finish();
  };
  const connected = runnerChoices.find(({ id }) => engines?.[id]?.subscription === true);
  const { guideFinished: finished } = state;
  const afterAI = state.language ? 3 : 2;
  const currentStep = step ?? (state.runner ? afterAI : 1);
  const paired = Object.values(state.chrome ?? {}).some((profiles) => profiles.length > 0);
  const startLabel = ko ? "지금 바로 시작하기" : "Start now";
  const skipLabel = ko ? "나중에 연결" : "Maybe later";
  const safeUrl = login?.url && /^https?:\/\//i.test(login.url) ? login.url : undefined;
  const loginStatusText = (current: LoginState) => {
    if (current === "starting") return ko ? "로그인을 준비하고 있어요…" : "Starting sign-in…";
    if (current === "needs_code")
      return ko
        ? "브라우저에 표시된 인증 코드를 입력해 주세요."
        : "Enter the authorization code shown in your browser.";
    return ko ? "브라우저에서 로그인을 완료해 주세요…" : "Finish signing in in your browser…";
  };
  const body = (
    <>
      {!finished && <GuideStepper step={currentStep} ko={ko} />}
      {!finished && currentStep !== 1 && runnerName && (
        <output className="text-[13px] text-muted-foreground">
          {ko ? `${runnerName} 연결됨` : `${runnerName} connected`}
        </output>
      )}
      {!finished && currentStep === 1 && (
        <div className="flex w-full flex-col items-start gap-3">
          {connected && (
            <Action
              disabled={task.busy || !!login}
              onClick={() => task.run(() => completeLogin(connected.id))}
            >
              {ko ? `${connected.name}로 바로 계속하기` : `Continue with ${connected.name}`}
            </Action>
          )}
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {ko
              ? "이 Mac에서 사용할 AI 구독을 선택하세요."
              : "Which AI subscription would you like to connect on this Mac?"}
          </p>
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            {ko
              ? "로그인은 터미널과 분리해 티투이 전용 프로필에만 저장돼요."
              : "Sign-in is saved only inside T2E's isolated profile, separate from your terminal."}
          </p>
          <div className="guide-providers">
            {runnerChoices.map((choice) => {
              const signedIn = engines?.[choice.id]?.subscription === true;
              return (
                <Action
                  variant="outline"
                  key={choice.id}
                  aria-label={choice.name}
                  disabled={task.busy || !!login}
                  onClick={() =>
                    task.run(() => (signedIn ? completeLogin(choice.id) : startSignIn(choice.id)))
                  }
                >
                  {ProviderIcon && <ProviderIcon provider={choice.id} />}
                  <span>{choice.name}</span>
                  {signedIn && <Badge variant="secondary">{ko ? "로그인됨" : "Signed in"}</Badge>}
                </Action>
              );
            })}
          </div>
          {login && (
            <div className="guide-login-progress flex flex-col gap-3 rounded-lg border border-border bg-secondary/40 p-3">
              <output className="text-[13px] leading-relaxed text-foreground">
                {loginStatusText(login.state)}
              </output>
              {login.state === "needs_code" && (
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void task.run(submitCode);
                  }}
                >
                  <Label className="flex min-w-0 flex-1 flex-col gap-1.5 text-[13px] font-medium">
                    {ko ? "인증 코드" : "Authorization code"}
                    <CodeInput
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder={ko ? "코드 입력" : "Enter code"}
                    />
                  </Label>
                  <Action type="submit" disabled={task.busy || !code.trim()}>
                    {ko ? "확인" : "Submit"}
                  </Action>
                </form>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {safeUrl && (
                  <Action
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => window.open(safeUrl, "_blank", "noopener,noreferrer")}
                  >
                    {ko ? "링크 열기" : "Open link"}
                  </Action>
                )}
                <Action
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={task.busy}
                  onClick={() => task.run(cancelSignIn)}
                >
                  {ko ? "취소" : "Cancel"}
                </Action>
              </div>
            </div>
          )}
        </div>
      )}
      {(finished || currentStep === 2) && (
        <>
          {finished && <p>{ko ? "연결 가이드를 마쳤어요." : "Setup complete."}</p>}
          {!finished && <p>{ko ? "표시 언어를 선택하세요." : "Choose your display language."}</p>}
          <div className="guide-languages">
            {(["en", "ko"] as const).map((value) => (
              <Action
                key={value}
                variant="outline"
                disabled={task.busy}
                aria-pressed={state.language === value}
                onClick={() => task.run(() => language(value))}
              >
                {value === "en" ? "English" : "한국어"}
              </Action>
            ))}
          </div>
        </>
      )}
      {!finished && currentStep === 3 && (
        <>
          <p>
            {ko
              ? "Chrome 프로필을 연결하면 AI가 해당 프로필로 웹 작업을 도울 수 있어요."
              : "Connect a Chrome profile so your AI can help with web tasks in that profile."}
          </p>
          <ScopedChrome state={state} finish={finish} />
        </>
      )}
      {!finished && currentStep !== 1 && (
        <div className="guide-actions">
          <Action
            variant="outline"
            disabled={task.busy}
            onClick={() => setStep(currentStep === 3 ? 2 : 1)}
          >
            {ko ? "이전" : "Back"}
          </Action>
          {currentStep === 3 && (
            <Action disabled={task.busy} onClick={() => task.run(finish)}>
              {paired ? startLabel : skipLabel}
            </Action>
          )}
        </div>
      )}
      {task.busy && !login && (
        <output className="text-[13px] text-muted-foreground">
          {ko ? "처리 중이에요…" : "Working…"}
        </output>
      )}
      {(task.error != null || loginError != null) && (
        <ErrorLine
          error={loginError ?? task.error}
          failed={ko ? "연결 작업을 마치지 못했어요." : "Could not complete the connection step."}
        />
      )}
    </>
  );
  if (embedded) return <div className="flex flex-col items-start gap-4">{body}</div>;
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">{ko ? "연결 가이드" : "Connection guide"}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3 px-5">{body}</CardContent>
    </Card>
  );
}
