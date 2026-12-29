import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { clearFailure, notifyFailure } from "@/components/ui/toast";
import { type Copy, errorMessage } from "@/lib/error-text";
import { textFor } from "@/lib/translation";
import { useAction } from "@/lib/use-action";
import { useCallback, useEffect, useState } from "react";
import { useDirectory } from "../organizations/store";
import { ChromeExtensionInstall } from "./ChromeExtensionInstall";
import { ProfileRow } from "./ProfileRow";
import { guide } from "./bridge";
import type { ChromeProfile, GuideState, PairTicket } from "./model";

export function useTask(failureId: string, fallback: Copy) {
  const { busy, error, run } = useAction<unknown>(null);
  return {
    busy,
    error,
    run: (task: () => Promise<void>) =>
      run(
        () => {
          clearFailure(failureId);
          return task();
        },
        (cause) => {
          notifyFailure(failureId, cause, fallback);
          return cause;
        },
      ),
  };
}

type PendingPair = { organization: string; profile: ChromeProfile; ticket: PairTicket };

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
  const [notice, setNotice] = useState("");
  const task = useTask("onboarding-chrome", {
    ko: "Chrome 프로필을 연결하지 못했어요.",
    en: "Could not complete Chrome pairing.",
  });
  const profiles = state.chrome[organization] ?? [];
  const available = candidates?.filter(({ id }) => !profiles.some((item) => item.id === id));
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
          {t("No Chrome profiles connected.", "연결된 Chrome 프로필이 없어요.")}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">
          {profiles.map((profile) => (
            <ProfileRow
              key={profile.id}
              profile={profile}
              same={profiles}
              action={t("Disconnect", "연결 해제")}
              busy={task.busy}
              onAction={() =>
                task.run(async () => {
                  await guide.revoke(organization, profile);
                })
              }
            />
          ))}
        </ul>
      )}
      {!pending && candidates === null && (
        <Button disabled={task.busy} onClick={() => task.run(open)}>
          {t("Connect a Chrome profile", "Chrome 프로필 연결")}
        </Button>
      )}
      {!pending && candidates !== null && (
        <div className="mt-2 flex flex-col gap-1.5 text-[13px]">
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t("Choose a Chrome profile to pair.", "연결할 Chrome 프로필을 고르세요.")}
          </p>
          {!candidates.length && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {t(
                "No profiles found on this Mac. Create a profile in Chrome and try again.",
                "이 Mac에서 Chrome 프로필을 찾지 못했어요. Chrome에서 프로필을 만든 뒤 다시 열어 주세요.",
              )}
            </p>
          )}
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {available?.map((profile) => (
              <ProfileRow
                key={profile.id}
                profile={profile}
                same={candidates}
                action={t("Pair", "연결")}
                busy={task.busy}
                onAction={() =>
                  task.run(async () => {
                    const ticket = await guide.beginPair(organization, profile);
                    setPending({ organization, profile, ticket });
                  })
                }
              />
            ))}
          </ul>
          <Button
            className="self-start"
            size="sm"
            variant="ghost"
            disabled={task.busy}
            onClick={() => {
              setCandidates(null);
              setNotice("");
            }}
          >
            {t("Cancel", "취소")}
          </Button>
        </div>
      )}
      {pending && (
        <div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t(
              "Open the T2E extension in {profile} and enter this code.",
              "{profile}에서 티투이 확장을 열고 코드를 입력하세요.",
              { profile: pending.profile.name },
            )}
          </p>
          <output className="text-[13px] text-muted-foreground">{pending.ticket.code}</output>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t("Valid for {seconds} seconds.", "유효 시간 {seconds}초", {
              seconds: pending.ticket.expiresInSeconds,
            })}
          </p>
          <ChromeExtensionInstall
            language={language}
            packagePath={pending.ticket.packagePath}
            disabled={task.busy}
            onError={(cause) =>
              notifyFailure("onboarding-chrome-ext", cause, {
                ko: "확장 경로를 열지 못했어요.",
                en: "Could not open the extension folder.",
              })
            }
          />
          <Button
            disabled={task.busy}
            onClick={() =>
              task.run(async () => {
                const status = await guide.verifyPair(pending.organization, pending.profile);
                if (status === "paired" || status === "paused") {
                  setCandidates(null);
                  setPending(null);
                  setNotice("");
                  onPaired?.(pending.organization);
                } else if (status === "disconnected") {
                  setPending(null);
                  setNotice(
                    t(
                      "The code expired. Select the profile to try again.",
                      "코드가 만료됐어요. 프로필을 다시 선택해 주세요.",
                    ),
                  );
                } else
                  setNotice(
                    t(
                      "Waiting for the code in the extension.",
                      "확장에서 코드 입력을 기다리고 있어요.",
                    ),
                  );
              })
            }
          >
            {t("Check connection", "연결 확인")}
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
            {t("Cancel", "취소")}
          </Button>
        </div>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
      {task.error != null && (
        <ErrorLine
          error={task.error}
          failed={t("Could not complete Chrome pairing.", "Chrome 연결을 마치지 못했어요.")}
        />
      )}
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
    <div>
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
