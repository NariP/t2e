import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { sessionLink } from "@/lib/remote-session-link";
import { signals } from "@/lib/signals";
import { useVisibleInterval } from "@/lib/use-event";
import { type Session, call, nativeWorkspace } from "@/lib/workspace";
import { Smartphone, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useRef, useState } from "react";
import { Button } from "./ui/button";
import "./remote-session-card.css";

type Status = { enabled: boolean; listening: boolean; url: string | null };
export function RemoteSessionCard({
  session,
  onClose,
}: { session?: Session; onClose?: () => void }) {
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
          setStatus(await call<Status>("remote_status"));
          setError("");
        },
        (e) => {
          setError(errorMessage(e, "원격 대화를 열지 못했어요."));
        },
        () => {
          checking.current = false;
        },
      );
    },
    10000,
    { on: !!session && nativeWorkspace },
  );
  const url =
    session && status?.enabled && status.listening && status.url
      ? sessionLink(status.url, session.projectId, session.id)
      : null;
  return (
    <section className="remote-session-card" aria-label="휴대폰에서 이어가기">
      <header>
        <span>
          <Smartphone size={15} /> 휴대폰에서 이어가기
        </span>
        {onClose && (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="원격 대화 안내 닫기"
            onClick={onClose}
          >
            <X size={14} />
          </Button>
        )}
      </header>
      {session ? (
        <>
          <strong>{session.title}</strong>
          {url ? (
            <>
              <div className="remote-session-actions">
                <Button
                  type="button"
                  size="sm"
                  onClick={async () => {
                    await attempt(
                      async () => {
                        await navigator.clipboard.writeText(url);
                        setCopied(true);
                      },
                      () => {
                        setError("아래 링크를 길게 눌러 복사해 주세요.");
                      },
                    );
                  }}
                >
                  {copied ? "복사했어요" : "대화 링크 복사"}
                </Button>
                <details>
                  <summary>QR 코드</summary>
                  <QRCodeSVG value={url} size={144} marginSize={4} title="이 대화를 여는 QR 코드" />
                </details>
              </div>
              <a href={url} target="_blank" rel="noreferrer">
                티투이 원격에서 열기
              </a>
              <small>
                연결된 휴대폰에서 이 대화가 열려요. 처음 쓰는 기기는 연결 코드가 필요해요.
              </small>
            </>
          ) : !status && nativeWorkspace && !error ? (
            <small>원격 연결 확인 중…</small>
          ) : (
            <>
              <small>
                {nativeWorkspace
                  ? "휴대폰용 원격 주소를 연결해 주세요."
                  : "티투이 Mac 앱에서 원격 주소를 확인해 주세요."}
              </small>
              {nativeWorkspace && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => signals.remoteSettings.send(undefined)}
                >
                  원격 연결 설정
                </Button>
              )}
            </>
          )}
          {error && <output data-inline="small">{error}</output>}
        </>
      ) : (
        <small>메시지를 한 번 보내거나 기존 대화를 열면 이 대화의 링크를 받을 수 있어요.</small>
      )}
    </section>
  );
}
