import { LinkProfiles } from "@/components/link-profiles";
import { Button } from "@/components/ui/button";
import { attempt } from "@/lib/attempt";
import { profilePrompt } from "@/lib/chat-link";
import { errorMessage } from "@/lib/error-text";
import { textFor } from "@/lib/translation";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";

export function PairedChrome({
  org,
  url,
  thread,
  label,
  language,
}: { org: string; url: string; thread?: string; label: string; language: "en" | "ko" }) {
  const t = textFor(language);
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
          t(
            "Chrome tab opened. Review this page's actions in the extension popup.",
            "Chrome 탭을 열었습니다. 확장 팝업에서 현재 페이지 작업을 검토하세요.",
          ),
        );
      },
      async (e) => {
        const prompt = profilePrompt(e);
        setChoose(Boolean(prompt));
        show(
          prompt ??
            errorMessage(e, t("Could not open the Chrome tab.", "Chrome 탭을 열지 못했어요.")),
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
