import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { signals } from "@/lib/signals";
import { useCallback, useEffect, useRef, useState } from "react";
import { attempt } from "../attempt";
import { useDirectory } from "../organizations/store";
import { Migration } from "./Migration";
import { guide } from "./bridge";
import {
  type ChromeProfile,
  type GuideState,
  type Language,
  type PairTicket,
  type RunnerId,
  runnerChoices,
} from "./model";

function useGuideState() {
  const [state, setState] = useState<GuideState | null>(null);
  const [error, setError] = useState("");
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
            setError("");
          }
        },
        (cause) => {
          if (active && at === revision) setError(String(cause));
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

function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await task();
      },
      async (cause) => {
        setError(String(cause));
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
  const task = useTask();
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
      (e) => {
        if (active) setNotice(String(e));
      },
    );
    return () => {
      active = false;
    };
  }, [autoOpen]);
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
      {task.error && (
        <p role="alert" className="text-[13px] text-destructive">
          {task.error}
        </p>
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
      <p role="alert" className="text-[13px] text-destructive">
        {error}
      </p>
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
  if (error)
    return (
      <p role="alert" className="text-[13px] text-destructive">
        {error}
      </p>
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
  input: MessageInput = Input,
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
  const { state, error } = useGuideState();
  const task = useTask();
  const [draft, setDraft] = useState("");
  const [answer, setAnswer] = useState("");
  const [openChrome, setOpenChrome] = useState(false);
  const [chooseRunner, setChooseRunner] = useState(false);
  const [chooseLanguage, setChooseLanguage] = useState(false);
  if (error)
    return (
      <p role="alert" className="text-[13px] text-destructive">
        {error}
      </p>
    );
  if (!state)
    return (
      <output className="text-[13px] text-muted-foreground">
        {displayLanguage === "ko" ? "불러오는 중…" : "Loading…"}
      </output>
    );
  const ko = (state.language ?? displayLanguage) === "ko";
  const runnerName = runnerChoices.find((item) => item.id === state.runner)?.name;
  const connect = async (runner: RunnerId) => {
    await guide.connect(runner);
    setChooseRunner(false);
    setAnswer("");
  };
  const language = async (value: Language) => {
    await guide.language(value);
    setChooseLanguage(false);
    signals.language.send(value);
  };
  const finish = async () => {
    await guide.finish();
    setOpenChrome(false);
  };
  const send = async () => {
    const command = draft.trim();
    if (!command) return;
    setDraft("");
    setAnswer("");
    if (/chrome|크롬/i.test(command)) {
      setOpenChrome(true);
      return;
    }
    if (/language|언어/i.test(command) && state.runner) {
      setChooseLanguage(true);
      return;
    }
    const request = runnerChoices.find(
      (choice) =>
        command.toLowerCase().includes(choice.id) ||
        command.includes({ codex: "코덱스", claude: "클로드", gemini: "제미나이" }[choice.id]),
    );
    if (request && /connect|login|로그인|연결/i.test(command)) {
      await connect(request.id);
      return;
    }
    if (/connect|구독|실행기|로그인|연결/i.test(command)) {
      setChooseRunner(true);
      return;
    }
    setAnswer(
      ko
        ? "AI 연결, 언어 또는 Chrome 프로필 연결 중 원하는 항목을 입력해 주세요."
        : "Ask to connect an AI subscription, choose a language, or connect a Chrome profile.",
    );
  };
  const showChrome = openChrome || (state.language && !state.guideFinished);
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      {!embedded && (
        <CardHeader className="px-5">
          <CardTitle className="text-[15px]">{ko ? "연결 가이드" : "Connection guide"}</CardTitle>
        </CardHeader>
      )}
      <CardContent className="flex flex-col items-start gap-3 px-5">
        {runnerName && (
          <output className="text-[13px] text-muted-foreground">
            {ko ? `${runnerName} 연결됨` : `${runnerName} connected`}
          </output>
        )}
        {(!state.runner || chooseRunner) && (
          <div>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko
                ? "이 Mac에서 사용할 AI 구독을 선택하세요."
                : "Which AI subscription would you like to connect on this Mac?"}
            </p>
            <div className="guide-providers">
              {runnerChoices.map((choice) => (
                <Action
                  variant="outline"
                  key={choice.id}
                  disabled={task.busy}
                  onClick={() => task.run(() => connect(choice.id))}
                >
                  {ProviderIcon && <ProviderIcon provider={choice.id} />}
                  {choice.name}
                </Action>
              ))}
            </div>
          </div>
        )}
        {state.runner && (!state.language || chooseLanguage) && (
          <div>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko ? "표시 언어를 선택하세요." : "Choose your display language."}
            </p>
            <Action disabled={task.busy} onClick={() => task.run(() => language("en"))}>
              English
            </Action>{" "}
            <Action disabled={task.busy} onClick={() => task.run(() => language("ko"))}>
              한국어
            </Action>
          </div>
        )}
        {showChrome && (
          <div>
            <ScopedChrome
              state={state}
              autoOpen={openChrome}
              finish={state.language ? finish : undefined}
            />
            {!state.guideFinished && state.language && (
              <Action variant="ghost" disabled={task.busy} onClick={() => task.run(finish)}>
                {ko ? "나중에 연결" : "Maybe later"}
              </Action>
            )}
          </div>
        )}
        {state.guideFinished && !openChrome && (
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {ko
              ? "가이드를 마쳤어요. 연결은 여기서 언제든 변경할 수 있어요."
              : "Setup complete. You can change your connections here at any time."}
          </p>
        )}
        {answer && <output className="text-[13px] text-muted-foreground">{answer}</output>}
        {task.busy && (
          <output className="text-[13px] text-muted-foreground">
            {ko
              ? "처리 중이에요. 로그인 요청은 Terminal 창에서 마쳐 주세요."
              : "Working… If you started sign-in, finish in the Terminal window."}
          </output>
        )}
        {task.error && (
          <p role="alert" className="text-[13px] text-destructive">
            {task.error}
          </p>
        )}
        {state.language && <Migration korean={ko} />}
        <form
          className="flex flex-col items-start gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void task.run(send);
          }}
        >
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {ko ? "메시지" : "Message"}
            <MessageInput
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={ko ? "크롬 프로필 연결해줘" : "Connect Codex"}
            />
          </Label>
          <Action type="submit" disabled={task.busy || !draft.trim()}>
            {ko ? "보내기" : "Send"}
          </Action>
        </form>
      </CardContent>
    </Card>
  );
}
