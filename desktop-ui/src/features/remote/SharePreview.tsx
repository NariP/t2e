import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/error-text";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { attempt } from "../attempt";
type Link = { id: string; url: string; minutes: number };
const shareLabels = {
  page: { ko: "로컬 페이지 스냅숏 공유", en: "Share local page snapshot" },
  file: { ko: "파일 스냅숏 공유", en: "Share a file snapshot" },
};
export function SharePreview({ org, tab, ko }: { org: string; tab?: string; ko: boolean }) {
  const [minutes, setMinutes] = useState("15");
  const [link, setLink] = useState<Link | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const lifetime = Number(minutes);
  const isValidLifetime = Number.isInteger(lifetime) && lifetime >= 1 && lifetime <= 60;
  const canPublish = !busy && !link && !!org && isValidLifetime;
  const shareLabel = tab ? shareLabels.page : shareLabels.file;
  async function publish() {
    setBusy(true);
    setNotice("");
    await attempt(
      async () => {
        const result = await invoke<Link | null>("remote_share_preview", {
          org,
          tab: tab ?? null,
          minutes: lifetime,
        });
        if (result) setLink(result);
      },
      async (cause) => {
        setNotice(
          errorMessage(cause, {
            ko: "스냅숏 링크를 만들지 못했어요. 원격 연결이 켜져 있는지 확인하고 다시 시도해 주세요.",
            en: "Couldn't create the snapshot link. Check that remote access is on and try again.",
          }),
        );
      },
      async () => {
        setBusy(false);
      },
    );
  }
  async function revoke() {
    if (!link) return;
    setBusy(true);
    await attempt(
      async () => {
        await invoke("remote_control", { action: { kind: "revokePreview", id: link.id } });
        setLink(null);
        setNotice("");
      },
      async (cause) => {
        setNotice(
          errorMessage(cause, {
            ko: "공유를 취소하지 못했어요. 다시 시도해 주세요.",
            en: "Couldn't revoke the preview. Try again.",
          }),
        );
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <label className="flex w-40 flex-col gap-1.5 text-[13px] font-medium">
        {ko ? "링크 유효 시간(분)" : "Link lifetime (minutes)"}
        <Input
          type="number"
          min={1}
          max={60}
          step={1}
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
        />
      </label>
      <Button variant="outline" disabled={!canPublish} onClick={() => void publish()}>
        {shareLabel[ko ? "ko" : "en"]}
      </Button>
      {link && (
        <p className="flex flex-wrap items-center gap-2 text-[13px]">
          <code className="min-w-0 break-all rounded-md bg-muted px-2 py-1">{link.url}</code>{" "}
          <Button variant="ghost" disabled={busy} onClick={() => void revoke()}>
            {ko ? "공유 취소" : "Revoke preview"}
          </Button>
        </p>
      )}
      {notice && (
        <p role="alert" className="text-[13px] text-destructive">
          {notice}
        </p>
      )}
    </div>
  );
}
