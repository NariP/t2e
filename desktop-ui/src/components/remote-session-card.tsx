import { CopyButton } from "@/components/copy-button";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { sessionLink } from "@/lib/remote-session-link";
import { signals } from "@/lib/signals";
import { useVisibleInterval } from "@/lib/use-event";
import { type Session, call, nativeWorkspace } from "@/lib/workspace";
import { Smartphone, X } from "lucide-react";
import { useRef, useState } from "react";
import { RemoteQrCode } from "./remote-qr-code";
import { Button } from "./ui/button";
import "./remote-session-card.css";

type Status = { enabled: boolean; listening: boolean; url: string | null };
export function RemoteSessionCard({
  session,
  onClose,
}: { session?: Pick<Session, "id" | "projectId" | "title">; onClose?: () => void }) {
  const t = useText();
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const checking = useRef(false);
  useVisibleInterval(
    () => {
      if (checking.current) return;
      checking.current = true;
      void attempt(
        async () => {
          setStatus(await call("remote_status"));
          setError("");
        },
        (e) => {
          setError(
            errorMessage(e, t("Couldn't open the remote chat.", "원격 대화를 열지 못했어요.")),
          );
        },
        () => {
          checking.current = false;
        },
      );
    },
    10000,
    { on: !!session && nativeWorkspace },
  );
  function renderConnection() {
    const baseUrl = status?.enabled && status.listening && status.url;
    const url = session && baseUrl ? sessionLink(baseUrl, session.projectId, session.id) : null;
    if (url)
      return (
        <>
          <div className="remote-session-actions">
            <CopyButton
              size="sm"
              text={url}
              onCopied={() => setCopied(true)}
              onFailure={() =>
                setError(
                  t(
                    "Press and hold the link below to copy it.",
                    "아래 링크를 길게 눌러 복사해 주세요.",
                  ),
                )
              }
            >
              {copied ? t("Copied", "복사했어요") : t("Copy chat link", "대화 링크 복사")}
            </CopyButton>
            <details>
              <summary>{t("QR code", "QR 코드")}</summary>
              <RemoteQrCode
                value={url}
                size={144}
                title={t("QR code that opens this chat", "이 대화를 여는 QR 코드")}
              />
            </details>
          </div>
          <a href={url} target="_blank" rel="noreferrer">
            {t("Open in T2E remote", "티투이 원격에서 열기")}
          </a>
          <small>
            {t(
              "This chat opens on your connected phone. A new device needs a pairing code.",
              "연결된 휴대폰에서 이 대화가 열려요. 처음 쓰는 기기는 연결 코드가 필요해요.",
            )}
          </small>
        </>
      );
    const isChecking = !status && nativeWorkspace && !error;
    if (isChecking) return <small>{t("Checking remote access…", "원격 연결 확인 중…")}</small>;
    return (
      <>
        <small>
          {nativeWorkspace
            ? t("Connect a remote address for your phone.", "휴대폰용 원격 주소를 연결해 주세요.")
            : t(
                "Check the remote address in the T2E Mac app.",
                "티투이 Mac 앱에서 원격 주소를 확인해 주세요.",
              )}
        </small>
        {nativeWorkspace && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => signals.remoteSettings.send(undefined)}
          >
            {t("Remote access settings", "원격 연결 설정")}
          </Button>
        )}
      </>
    );
  }

  return (
    <section
      className="remote-session-card"
      aria-label={t("Continue on your phone", "휴대폰에서 이어가기")}
    >
      <header>
        <span>
          <Smartphone size={15} /> {t("Continue on your phone", "휴대폰에서 이어가기")}
        </span>
        {onClose && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("Close remote chat info", "원격 대화 안내 닫기")}
            onClick={onClose}
          >
            <X />
          </Button>
        )}
      </header>
      {session ? (
        <>
          <strong>{session.title}</strong>
          {renderConnection()}
          {error && <output data-inline="small">{error}</output>}
        </>
      ) : (
        <small>
          {t(
            "Send a message or open an existing chat to get a link to it.",
            "메시지를 한 번 보내거나 기존 대화를 열면 이 대화의 링크를 받을 수 있어요.",
          )}
        </small>
      )}
    </section>
  );
}
