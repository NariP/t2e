import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/error-text";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { attempt } from "../attempt";
import { guide } from "../onboarding/bridge";
import type { ChromeProfile } from "../onboarding/model";

export function PairedChrome({
  org,
  url,
  thread,
  label,
  ko,
}: { org: string; url: string; thread?: string; label: string; ko: boolean }) {
  const [profiles, setProfiles] = useState<ChromeProfile[]>([]);
  const [chosen, choose] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, show] = useState("");
  async function open(profile?: string) {
    if (busy) return;
    setBusy(true);
    show("");
    await attempt(
      async () => {
        const options = (await guide.load()).chrome[org] ?? [];
        if (!profile && options.length > 1) {
          setProfiles(options);
          return;
        }
        await invoke("chrome_open_url", {
          organizationId: org,
          profileId: profile ?? options[0]?.id ?? null,
          ...(thread ? { threadId: thread } : {}),
          url,
        });
        setProfiles([]);
        show(
          ko
            ? "Chrome 탭을 열었습니다. 확장 팝업에서 현재 페이지 작업을 검토하세요."
            : "Chrome tab opened. Review this page's actions in the extension popup.",
        );
      },
      async (e) =>
        show(errorMessage(e, ko ? "Chrome 탭을 열지 못했어요." : "Could not open the Chrome tab.")),
      async () => setBusy(false),
    );
  }
  return (
    <>
      <Button variant="outline" disabled={busy} onClick={() => void open()}>
        {label}
      </Button>
      {profiles.length > 1 && (
        <>
          <label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {ko ? "Chrome 프로필" : "Chrome profile"}
            <Select
              label={ko ? "Chrome 프로필" : "Chrome profile"}
              value={chosen}
              onValueChange={choose}
              options={[
                { value: "", label: ko ? "프로필 선택" : "Choose profile" },
                ...profiles.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </label>
          <Button disabled={busy || !chosen} onClick={() => void open(chosen)}>
            {ko ? "선택한 프로필에서 열기" : "Open in selected profile"}
          </Button>
        </>
      )}
      {message && <output className="text-[13px] text-muted-foreground">{message}</output>}
    </>
  );
}
