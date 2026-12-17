import { useInterval } from "@/lib/use-event";
import type { Approval } from "@/lib/workspace";
import { ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import "./login-code.css";

export function LoginCodeStatus({ status }: { status?: string }) {
  if (status === "filled")
    return (
      <span className="login-code-status">
        <ShieldCheck size={15} />
        입력됨
      </span>
    );
  if (status === "changed") return <span className="login-code-status">입력칸이 바뀜</span>;
  return null;
}

export function LoginCodeCard({
  approval,
  disabled = false,
  onAnswer,
}: {
  approval: Approval;
  disabled?: boolean;
  onAnswer: (allow: boolean, answers: Record<string, string>) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const { expiresAt = 0, length, address } = approval.code ?? {};
  const remaining = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const expired = remaining === 0;
  useInterval(() => setNow(Date.now()), 500, !expired);
  useEffect(() => {
    if (expired) return;
    const el = input.current;
    const active = document.activeElement;
    if (!active?.matches("input,textarea,[contenteditable=true],[role=textbox]"))
      el?.focus({ preventScroll: true });
    return () => {
      if (el) el.value = "";
    };
  }, [expired]);
  async function send(allow: boolean) {
    if (sending.current || disabled) return;
    const el = input.current;
    if (allow && !expired && Date.now() >= expiresAt) {
      setNow(Date.now());
      return;
    }
    const value = expired ? "@resend" : (el?.value.replace(/[\s-]/g, "") ?? "");
    if (
      allow &&
      !expired &&
      (!/^[a-zA-Z0-9]{4,12}$/.test(value) || (length && value.length !== length))
    ) {
      setFailed(true);
      return;
    }
    if (el) el.value = "";
    sending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await onAnswer(allow, allow ? { loginCode: value } : {});
    } catch {
      setFailed(true);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  if (!approval.code) return null;
  return (
    <div className="login-code-card">
      <div>
        <ShieldCheck size={16} />
        <strong>{approval.title}</strong>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="인증 취소"
          disabled={disabled || busy}
          onClick={() => void send(false)}
        >
          <X size={14} />
        </Button>
      </div>
      <bdi dir="ltr">{address}</bdi>
      {expired ? (
        <div>
          만료됨 ·{" "}
          <Button
            variant="outline"
            type="button"
            size="sm"
            disabled={disabled || busy}
            onClick={() => void send(true)}
          >
            새 인증번호 요청
          </Button>
        </div>
      ) : (
        <div>
          <Input
            ref={input}
            type="password"
            autoComplete="one-time-code"
            aria-label="로그인 인증번호"
            enterKeyHint="send"
            aria-invalid={failed}
            disabled={disabled || busy}
            onPaste={(e) => {
              e.preventDefault();
              e.currentTarget.setRangeText(
                e.clipboardData.getData("text").replace(/[\s-]/g, ""),
                e.currentTarget.selectionStart ?? 0,
                e.currentTarget.selectionEnd ?? 0,
                "end",
              );
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(true);
              }
            }}
          />
          <time>
            {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
          </time>
        </div>
      )}
      {failed && <span role="alert">인증번호 확인 필요</span>}
    </div>
  );
}
