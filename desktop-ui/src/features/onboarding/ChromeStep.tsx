import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import type { Copy } from "@/lib/error-text";
import { textFor } from "@/lib/translation";
import { useAction } from "@/lib/use-action";
import { useInterval } from "@/lib/use-event";
import { useNow } from "@/lib/use-now";
import { Clock, Copy as CopyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useDirectory } from "../organizations/store";
import { ChromeExtensionInstall } from "./ChromeExtensionInstall";
import { ProfileTile, type TileState } from "./ProfileTile";
import { guide } from "./bridge";
import type { ChromeProfile, GuideState, PairTicket } from "./model";

export function useTask() {
  const { busy, error, run } = useAction<unknown>(null);
  return {
    busy,
    error,
    run: (task: () => Promise<void>) => run(task, (cause) => cause),
  };
}

type PendingPair = { profile: ChromeProfile; ticket: PairTicket; until: number };
type Problem = { cause: unknown; failed: Copy };
const CHECK_EVERY_MS = 1500;
const CENTERED = "justify-center text-center [&_summary]:mx-auto";
const LIST_FAILED = {
  ko: "Chrome 프로필 목록을 읽지 못했어요.",
  en: "Could not read the Chrome profiles.",
};
const PAIR_FAILED = {
  ko: "Chrome 프로필을 연결하지 못했어요.",
  en: "Could not connect the Chrome profile.",
};

function remaining(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function ChromePicker({
  organization,
  state,
  autoOpen = false,
  onPaired,
}: {
  organization: string;
  state: GuideState;
  autoOpen?: boolean;
  onPaired?: (org: string) => void;
}) {
  const language = state.language ?? "en";
  const t = textFor(language);
  const [candidates, setCandidates] = useState<ChromeProfile[] | null>(null);
  const [pending, setPending] = useState<PendingPair | null>(null);
  const [expired, setExpired] = useState<ChromeProfile | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [showsInstall, setShowsInstall] = useState(false);
  const checking = useRef(false);
  const task = useTask();
  const paired = state.chrome[organization] ?? [];
  const now = useNow(1000, !!pending);
  const total = pending?.ticket.expiresInSeconds ?? 0;
  const left = pending ? Math.min(total, Math.max(0, Math.ceil((pending.until - now) / 1000))) : 0;
  const act = (failed: Copy, work: () => Promise<void>) =>
    task.run(async () => {
      setProblem(null);
      await attempt(work, (cause) => setProblem({ cause, failed }));
    });
  const list = () =>
    act(LIST_FAILED, async () => {
      setCandidates(await guide.profiles());
    });
  const stop = (profile: ChromeProfile | null) => {
    setPending(null);
    setShowsInstall(false);
    setExpired(profile);
  };
  const begin = (profile: ChromeProfile) =>
    act(PAIR_FAILED, async () => {
      setExpired(null);
      const ticket = await guide.beginPair(organization, profile);
      setPending({ profile, ticket, until: Date.now() + ticket.expiresInSeconds * 1000 });
    });
  const check = useEffectEvent(async () => {
    if (!pending || checking.current) return;
    checking.current = true;
    const { profile } = pending;
    await attempt(
      async () => {
        const status = await guide.verifyPair(organization, profile);
        if (status === "paired" || status === "paused") {
          stop(null);
          onPaired?.(organization);
        } else if (status === "disconnected") stop(profile);
      },
      (cause) => {
        stop(null);
        setProblem({ cause, failed: PAIR_FAILED });
      },
      () => {
        checking.current = false;
      },
    );
  });
  useInterval(() => void check(), CHECK_EVERY_MS, !!pending);
  const isOutOfTime = !!pending && left === 0;
  const expire = useEffectEvent(() => stop(pending?.profile ?? null));
  useEffect(() => {
    if (isOutOfTime) expire();
  }, [isOutOfTime]);
  const loadAtOnce = useEffectEvent(() => void list());
  useEffect(() => {
    if (autoOpen) loadAtOnce();
  }, [autoOpen]);

  const known = candidates ?? [];
  const shown = [...known, ...paired.filter((item) => !known.some(({ id }) => id === item.id))];
  const stateOf = (profile: ChromeProfile): TileState => {
    if (pending?.profile.id === profile.id) return "pending";
    if (paired.some(({ id }) => id === profile.id)) return "paired";
    return expired?.id === profile.id ? "failed" : "idle";
  };
  const failure = problem && (
    <ErrorLine
      className={shown.length || candidates !== null ? undefined : CENTERED}
      error={problem.cause}
      failed={problem.failed}
    />
  );
  if (!shown.length && candidates === null)
    return (
      <div className="flex min-h-28 w-full flex-1 flex-col items-center justify-center gap-2.5 rounded-xl bg-secondary p-4 text-center">
        <span className="text-[13px] text-muted-foreground">
          {t("No Chrome profiles connected.", "연결된 Chrome 프로필이 없어요.")}
        </span>
        <Button disabled={task.busy} onClick={() => void list()}>
          {t("Connect a Chrome profile", "Chrome 프로필 연결")}
        </Button>
        {failure}
      </div>
    );
  return (
    <div className="flex w-full flex-col gap-2.5">
      {pending && (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <output
              data-inline
              className="font-mono text-lg leading-6 font-semibold tracking-wider"
            >
              {pending.ticket.code}
            </output>
            <CopyButton
              text={pending.ticket.code}
              variant="ghost"
              size="icon-xs"
              aria-label={t("Copy code", "코드 복사")}
              onFailure={(cause) =>
                setProblem({
                  cause,
                  failed: { ko: "코드를 복사하지 못했어요.", en: "Could not copy the code." },
                })
              }
            >
              <CopyIcon />
            </CopyButton>
            <span
              role="timer"
              aria-label={t("Time left", "남은 시간")}
              className="inline-flex items-center gap-1 text-[13px] text-muted-foreground tabular-nums"
            >
              <Clock className="size-3.5" />
              {remaining(left)}
            </span>
            <span className="flex-1" />
            <Button
              variant="link"
              size="xs"
              className="px-1 text-[13px] text-foreground underline"
              disabled={task.busy}
              onClick={() =>
                act(PAIR_FAILED, async () => {
                  await guide.revoke(organization, pending.profile);
                  stop(null);
                })
              }
            >
              {t("Cancel", "취소")}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
            <span>
              {t(
                "Enter this code in the T2E extension in {profile}.",
                "{profile}의 티투이 확장에 이 코드를 넣으세요.",
                { profile: pending.profile.name },
              )}
            </span>
            <Button
              variant="link"
              size="xs"
              className="h-auto p-0 text-[13px] text-foreground underline"
              aria-expanded={showsInstall}
              onClick={() => setShowsInstall((shows) => !shows)}
            >
              {t("How to install the extension", "확장 설치 방법")}
            </Button>
          </div>
          {showsInstall && (
            <ChromeExtensionInstall
              language={language}
              packagePath={pending.ticket.packagePath}
              disabled={task.busy}
              onError={(cause) =>
                setProblem({
                  cause,
                  failed: {
                    ko: "확장 경로를 열지 못했어요.",
                    en: "Could not open the extension folder.",
                  },
                })
              }
            />
          )}
        </div>
      )}
      {candidates?.length === 0 && (
        <span className="text-[13px] text-muted-foreground">
          {t(
            "No profiles found on this Mac. Create a profile in Chrome and try again.",
            "이 Mac에서 Chrome 프로필을 찾지 못했어요. Chrome에서 프로필을 만든 뒤 다시 열어 주세요.",
          )}
        </span>
      )}
      <ul className="m-0 grid w-full list-none grid-cols-2 gap-1.5 p-0">
        {shown.map((profile) => (
          <li key={profile.id} className="min-w-0">
            <ProfileTile
              profile={profile}
              same={shown}
              state={stateOf(profile)}
              language={language}
              disabled={task.busy || !!pending}
              onConnect={() => void begin(profile)}
              onDisconnect={() =>
                act(PAIR_FAILED, async () => {
                  await guide.revoke(organization, profile);
                })
              }
            />
          </li>
        ))}
      </ul>
      {candidates === null && (
        <Button
          className="self-start"
          variant="outline"
          size="sm"
          disabled={task.busy}
          onClick={() => void list()}
        >
          {t("Connect a Chrome profile", "Chrome 프로필 연결")}
        </Button>
      )}
      {expired && (
        <ErrorLine>
          {t(
            "The code ran out of time. Select the {profile} card again.",
            "코드 시간이 지났어요. {profile} 카드를 다시 눌러 주세요.",
            { profile: expired.name },
          )}
        </ErrorLine>
      )}
      {failure}
    </div>
  );
}

export function ScopedChrome({
  state,
  autoOpen,
  onPaired,
}: { state: GuideState; autoOpen?: boolean; onPaired?: (org: string) => void }) {
  const { directory, error } = useDirectory();
  const [selection, setSelection] = useState("");
  const language = state.language ?? "en";
  const t = textFor(language);
  if (error)
    return (
      <ErrorLine
        error={error}
        failed={t("Could not load organizations.", "조직 목록을 불러오지 못했어요.")}
      />
    );
  if (!directory)
    return (
      <output className="text-[13px] text-muted-foreground">
        {t("Loading organizations…", "조직 불러오는 중…")}
      </output>
    );
  const selected = directory.organizations.some((org) => org.id === selection) ? selection : "";
  const current =
    directory.current ??
    (directory.organizations.length === 1
      ? (directory.organizations[0]?.id ?? selected)
      : selected);
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-3">
      {!directory.current && directory.organizations.length > 1 && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {t("Organization", "조직")}{" "}
          <Select
            label={t("Organization", "조직")}
            value={current}
            onValueChange={setSelection}
            options={[
              { value: "", label: t("Choose an organization", "조직 선택") },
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
          onPaired={onPaired}
        />
      )}
    </div>
  );
}
