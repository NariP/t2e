import { STORAGE_REQUEST } from "@/lib/slash-commands";
import { storageSize } from "@/lib/storage";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { HardDrive } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { notifyFailure } from "./ui/toast";
import "./today-notices.css";

let check: Promise<number | null> | null = null;
let settled = false;
const readNotice = () => {
  check ??= call<number | null>("storage_notice");
  return check;
};

export function StorageNotice({ onCleanup }: { onCleanup: (request: string) => void }) {
  const [bytes, setBytes] = useState<number | null>(null);
  useEffect(() => {
    if (!nativeWorkspace || remoteWorkspace || settled) return;
    let live = true;
    readNotice().then(
      (found) => {
        if (live && !settled && typeof found === "number") setBytes(found);
      },
      (e) => {
        notifyFailure("storage-notice", e, "저장 공간을 확인하지 못했어요.");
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
    <aside className="notice-chat-card storage-notice" aria-label="저장 공간 안내">
      <header>
        <span className="notice-service">
          <HardDrive size={14} aria-hidden />
          저장 공간
        </span>
      </header>
      <p className="notice-chat-body">
        정리할 수 있는 임시 파일·캐시가 {storageSize(bytes)} 쌓였어요. 대화에서 유형별 용량을 보고
        고른 것만 정리할 수 있어요.
      </p>
      <footer>
        <Button variant="ghost" onClick={close}>
          닫기
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            close();
            onCleanup(STORAGE_REQUEST);
          }}
        >
          대화로 정리하기
        </Button>
      </footer>
    </aside>
  );
}
