import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { useNow } from "@/lib/use-now";
import type { ReactNode, RefObject } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";

type ConfirmationProps = {
  expiresAt?: number;
  busy: boolean;
  disabled: boolean;
  confirmLabel: string;
  countdown: (time: string) => string;
  keepCloseButton?: boolean;
  expiredLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
  children: ReactNode;
};

export function DeploymentConfirmation({
  expiresAt,
  busy,
  disabled,
  confirmLabel,
  countdown,
  keepCloseButton,
  expiredLabel,
  onCancel,
  onConfirm,
  children,
}: ConfirmationProps) {
  const t = useText();
  const expired =
    expiredLabel ??
    t(
      "Time is up. Close this dialog and review again.",
      "확인 시간이 지났어요. 닫고 다시 검토해 주세요.",
    );
  const clock = useNow(1000, expiresAt != null);
  const remaining = Math.max(0, Math.ceil(((expiresAt ?? 0) - clock) / 1000));
  const time = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  function preventBusyClose(event: Event) {
    if (busy) event.preventDefault();
  }
  return (
    <Dialog
      open={expiresAt != null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <DialogContent
        className="build-approval-dialog"
        showCloseButton={keepCloseButton || !busy}
        onEscapeKeyDown={preventBusyClose}
        onInteractOutside={preventBusyClose}
      >
        {children}
        <p className="build-approval-note">{remaining || !expired ? countdown(time) : expired}</p>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            {t("Cancel", "취소")}
          </Button>
          <Button
            disabled={busy || disabled || !remaining}
            onClick={() => {
              if (expiresAt && Date.now() < expiresAt) onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export async function commitDeployment<T>({
  lock,
  version,
  work,
  complete,
  setWorking,
  close,
  report,
  failure,
  reload,
}: {
  lock: RefObject<boolean>;
  version: RefObject<number>;
  work: () => Promise<T>;
  complete: (result: T) => void;
  setWorking: (busy: boolean) => void;
  close: () => void;
  report: (error: string) => void;
  failure: string;
  reload: (failed: boolean) => Promise<void>;
}) {
  if (lock.current) return;
  lock.current = true;
  const gen = version.current;
  setWorking(true);
  report("");
  await attempt(
    async () => {
      const result = await work();
      if (gen !== version.current) return;
      close();
      complete(result);
      await reload(false);
    },
    async (cause) => {
      if (gen !== version.current) return;
      close();
      await reload(true);
      if (gen === version.current) report(errorMessage(cause, failure));
    },
    () => {
      lock.current = false;
      if (gen === version.current) setWorking(false);
    },
  );
}
