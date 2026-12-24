import { Button } from "@/components/ui/button";
import { useText } from "@/features/organizations/language";
import type { RunOffer } from "@/lib/ipc.generated";
import { Check, MessageCircleQuestion, Play, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

const ICON = "size-4 shrink-0";
const READY_MS = 500;
const RAN_MS = 3000;

function FileName({ offer }: { offer: RunOffer }) {
  const dot = offer.name.lastIndexOf(".");
  const cut = dot > 0 ? dot : offer.name.length;
  return (
    <span className="flex min-w-0 flex-1 text-xs leading-4 font-medium" title={offer.path}>
      <span className="truncate">{offer.name.slice(0, cut)}</span>
      <span className="shrink-0">{offer.name.slice(cut)}</span>
    </span>
  );
}

function Message({ to, app, body }: { to: string; app: string; body: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-1.5 text-xs leading-4 font-medium">
      <span className="truncate text-muted-foreground" title={`${to} · ${app}`}>
        {to}
      </span>
      <span className="max-h-16 overflow-y-auto break-words whitespace-pre-wrap" data-message-body>
        {body}
      </span>
    </div>
  );
}

function stateName(offer: RunOffer, text: ReturnType<typeof useText>) {
  if (offer.body === null)
    return offer.ran ? text("Opened", "열었어요") : text("Run this file?", "이 파일을 실행할까요?");
  return offer.ran ? text("Sent", "보냈어요") : text("Send this?", "이대로 보낼까요?");
}

function LineButton({
  label,
  disabled,
  onClick,
  children,
}: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button size="icon-xs" variant="ghost" aria-label={label} disabled={disabled} onClick={onClick}>
      <span className="flex size-4.5 items-center justify-center rounded-full bg-muted [--icon-art-size:10px] [--icon-stroke:2.5]">
        {children}
      </span>
    </Button>
  );
}

export function CommandBarOffer({
  offer,
  settled,
  busy,
  onAnswer,
  onClear,
}: {
  offer: RunOffer;
  settled: boolean;
  busy: boolean;
  onAnswer: (run: boolean) => void;
  onClear: () => void;
}) {
  const text = useText();
  const [ready, setReady] = useState(false);
  const [gone, setGone] = useState(false);
  const leaves = offer.ran && !settled;
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), READY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!leaves) return;
    const timer = window.setTimeout(() => setGone(true), RAN_MS);
    return () => window.clearTimeout(timer);
  }, [leaves]);
  if (gone && !settled) return null;
  const state = stateName(offer, text);
  const isMessage = offer.body !== null && !offer.ran;
  return (
    <div
      className={`flex min-h-7 gap-1 px-1 ${isMessage ? "overlay-row items-start" : "items-center"}`}
      data-run-offer={offer.id}
    >
      <span
        role="img"
        aria-label={state}
        title={state}
        className={isMessage ? "mt-1.5 flex h-4" : "flex h-4"}
      >
        {offer.ran ? (
          <Check className={`overlay-check ${ICON} text-status-success`} />
        ) : (
          <MessageCircleQuestion className={`${ICON} text-primary`} />
        )}
      </span>
      {isMessage ? (
        <Message to={offer.name} app={offer.path} body={offer.body ?? ""} />
      ) : (
        <FileName offer={offer} />
      )}
      <div className={isMessage ? "mt-0.5 flex items-center" : "flex items-center"}>
        {(settled || !offer.ran) && (
          <LineButton
            label={text("Dismiss", "닫기")}
            disabled={busy}
            onClick={settled ? onClear : () => onAnswer(false)}
          >
            <X />
          </LineButton>
        )}
        {!offer.ran && (
          <LineButton
            label={offer.body === null ? text("Run", "실행") : text("Send", "보내기")}
            disabled={busy || !ready}
            onClick={() => onAnswer(true)}
          >
            <Play className="fill-current" />
          </LineButton>
        )}
      </div>
    </div>
  );
}
