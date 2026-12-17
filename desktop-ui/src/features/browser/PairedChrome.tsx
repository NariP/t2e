import { LinkProfiles } from "@/components/link-profiles";
import { Button } from "@/components/ui/button";
import { attempt } from "@/lib/attempt";
import { profilePrompt } from "@/lib/chat-link";
import { errorMessage } from "@/lib/error-text";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";

export function PairedChrome({
  org,
  url,
  thread,
  label,
  ko,
}: { org: string; url: string; thread?: string; label: string; ko: boolean }) {
  const [choose, setChoose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, show] = useState("");
  async function open() {
    if (busy) return;
    setBusy(true);
    show("");
    await attempt(
      async () => {
        setChoose(false);
        await invoke("chrome_open_url", {
          organizationId: org,
          profileId: null,
          ...(thread ? { threadId: thread } : {}),
          url,
        });
        show(
          ko
            ? "Chrome 탭을 열었습니다. 확장 팝업에서 현재 페이지 작업을 검토하세요."
            : "Chrome tab opened. Review this page's actions in the extension popup.",
        );
      },
      async (e) => {
        const prompt = profilePrompt(e);
        setChoose(Boolean(prompt));
        show(
          prompt ??
            errorMessage(e, ko ? "Chrome 탭을 열지 못했어요." : "Could not open the Chrome tab."),
        );
      },
      async () => setBusy(false),
    );
  }
  return (
    <>
      <Button variant="outline" disabled={busy} onClick={() => void open()}>
        {label}
      </Button>
      {choose && <LinkProfiles org={org} onSelected={() => void open()} />}
      {message && <output className="text-[13px] text-muted-foreground">{message}</output>}
    </>
  );
}
