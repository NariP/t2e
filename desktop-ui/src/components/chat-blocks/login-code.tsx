import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { useInterval } from "@/lib/use-event";
import type { Approval } from "@/lib/workspace";
import { ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import "./login-code.css";

export function LoginCodeStatus({ status }: { status?: string }) {
  const t = useText();
  if (status === "filled")
    return (
      <span className="login-code-status">
        <ShieldCheck size={15} />
        {t("Entered", "입력됨")}
      </span>
    );
  if (status === "changed")
    return <span className="login-code-status">{t("Field changed", "입력칸이 바뀜")}</span>;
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
  const t = useText();
  const area = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const { expiresAt = 0, length, address, frames = [] } = approval.code ?? {};
  const secret = approval.code?.kind === "secret";
  const fields = approval.code?.fields ?? [
    { name: t("Sign-in code", "로그인 인증번호"), label: "", length },
  ];
  const remaining = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const expired = remaining === 0;
  useInterval(() => setNow(Date.now()), 500, !expired);
  useEffect(() => {
    if (expired) return;
    const inputs = Array.from(area.current?.querySelectorAll("input") ?? []);
    const active = document.activeElement;
    if (!active?.matches("input,textarea,[contenteditable=true],[role=textbox]"))
      inputs[0]?.focus({ preventScroll: true });
    return () => {
      for (const el of inputs) el.value = "";
    };
  }, [expired]);
  async function send(allow: boolean) {
    if (sending.current || disabled) return;
    const inputs = Array.from(area.current?.querySelectorAll("input") ?? []);
    if (allow && !expired && Date.now() >= expiresAt) {
      setNow(Date.now());
      return;
    }
    const values = inputs.map((el) => (secret ? el.value : el.value.replace(/[\s-]/g, "")));
    const invalid = values.findIndex((v, i) => {
      const size = Array.from(v).length;
      const expected = fields[i]?.length;
      const isInvalid = size < 1 || size > 200 || Boolean(expected && size !== expected);
      return isInvalid;
    });
    const shouldValidate = allow && !expired;
    if (shouldValidate && (invalid >= 0 || values.length !== fields.length)) {
      setFailed(true);
      inputs[invalid]?.focus();
      return;
    }
    let value = secret ? "@retry" : "@resend";
    if (shouldValidate) value = approval.code?.fields ? JSON.stringify(values) : (values[0] ?? "");
    for (const el of inputs) el.value = "";
    sending.current = true;
    setBusy(true);
    setFailed(false);
    await attempt(
      () => onAnswer(allow, allow ? { loginCode: value } : {}),
      () => setFailed(true),
    );
    sending.current = false;
    setBusy(false);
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
          aria-label={
            secret ? t("Cancel entry", "입력 취소") : t("Cancel verification", "인증 취소")
          }
          disabled={disabled || busy}
          onClick={() => void send(false)}
        >
          <X />
        </Button>
      </div>
      <bdi dir="ltr">{address}</bdi>
      {frames.length > 0 && (
        <small>
          {t("Goes into another site inside this page", "이 페이지 안의 다른 사이트로 들어가요")} ·{" "}
          <bdi dir="ltr">{frames.join(", ")}</bdi>
        </small>
      )}
      {expired ? (
        <div>
          {approval.code.closed ? t("Closed", "닫힘") : t("Expired", "만료됨")} ·{" "}
          <Button
            variant="outline"
            type="button"
            size="sm"
            disabled={disabled || busy}
            onClick={() => void send(true)}
          >
            {secret ? t("Enter again", "다시 입력") : t("Request a new code", "새 인증번호 요청")}
          </Button>
        </div>
      ) : (
        <div className="private-fields" ref={area}>
          {fields.map((field, i) => (
            <label key={field.name}>
              <span>{field.name}</span>
              {field.label && (
                <small>
                  {t("Actual field", "실제 입력칸")} · <bdi>{field.label}</bdi>
                </small>
              )}
              <Input
                type="password"
                autoComplete={secret ? "off" : "one-time-code"}
                aria-label={field.name}
                enterKeyHint={i === fields.length - 1 ? "send" : "next"}
                aria-invalid={failed}
                disabled={disabled || busy}
                onPaste={(e) => {
                  if (secret) return;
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
                    const next = area.current?.querySelectorAll("input")[i + 1];
                    if (next) next.focus();
                    else void send(true);
                  }
                }}
              />
            </label>
          ))}
          <div className="inline-card-actions">
            <time>
              {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
            </time>
            <Button
              type="button"
              size="sm"
              disabled={disabled || busy}
              onClick={() => void send(true)}
            >
              {t("Enter", "입력하기")}
            </Button>
          </div>
        </div>
      )}
      {failed && <ErrorLine>{t("Check what you entered", "입력값 확인 필요")}</ErrorLine>}
    </div>
  );
}
