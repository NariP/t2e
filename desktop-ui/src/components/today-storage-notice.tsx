import { useText } from "@/features/organizations/language";
import { formatBytes } from "@/lib/format";
import { STORAGE_REQUEST } from "@/lib/slash-commands";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { HardDrive } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { notifyFailure } from "./ui/toast";
import "./today-notices.css";

let check: Promise<number | null> | null = null;
let settled = false;
const readNotice = () => {
  check ??= call("storage_notice");
  return check;
};

export function StorageNotice({ onCleanup }: { onCleanup: (request: string) => void }) {
  const t = useText();
  const [bytes, setBytes] = useState<number | null>(null);
  useEffect(() => {
    if (!nativeWorkspace || remoteWorkspace || settled) return;
    let live = true;
    readNotice().then(
      (found) => {
        if (live && !settled && typeof found === "number") setBytes(found);
      },
      (e) => {
        notifyFailure("storage-notice", e, {
          en: "Could not check storage.",
          ko: "저장 공간을 확인하지 못했어요.",
        });
      },
    );
    return () => {
      live = false;
    };
  }, []);
  if (bytes === null) return null;
  const close = () => {
    settled = true;
    setBytes(null);
  };
  return (
    <aside
      className="notice-chat-card storage-notice"
      aria-label={t("Storage notice", "저장 공간 안내")}
    >
      <header>
        <span className="notice-service">
          <HardDrive size={14} aria-hidden />
          {t("Storage", "저장 공간")}
        </span>
      </header>
      <p className="notice-chat-body">
        {t(
          "{size} of temporary files and cache can be cleaned up. In a chat you can see the size of each kind and clean up only what you choose.",
          "정리할 수 있는 임시 파일·캐시가 {size} 쌓였어요. 대화에서 유형별 용량을 보고 고른 것만 정리할 수 있어요.",
          { size: formatBytes(bytes) },
        )}
      </p>
      <footer>
        <Button variant="ghost" onClick={close}>
          {t("Close", "닫기")}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            close();
            onCleanup(STORAGE_REQUEST(t));
          }}
        >
          {t("Clean up in a chat", "대화로 정리하기")}
        </Button>
      </footer>
    </aside>
  );
}
