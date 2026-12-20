import { type Copy, displayLanguage, errorText } from "@/lib/error-text";
import { useHostEvent } from "@/lib/host-events";
import { signals } from "@/lib/signals";
import { useEffect } from "react";
import { Toaster as Sonner, toast } from "sonner";
import { ErrorDetail } from "./error-line";
import "./toast.css";

export function Toaster() {
  useHostEvent("t2e:storage-check-failed", () => {
    const message =
      displayLanguage() === "ko"
        ? "저장소 검사에 실패했어요. 기존 백업을 보관했고 새 백업은 검사에 통과한 뒤 만들어요."
        : "The storage check failed. Existing backups were kept. New backups will resume after a successful check.";
    notify(message, { kind: "error", id: "storage-check-failed" });
  });
  signals.warning.useOn(({ message, detail }) => appToast.warning(message, { detail }));
  return (
    <Sonner
      position="bottom-right"
      closeButton
      visibleToasts={3}
      toastOptions={{ className: "ui-toast" }}
    />
  );
}

export type ToastKind = "default" | "done" | "success" | "info" | "warning" | "error";
type Options =
  | { kind?: Exclude<ToastKind, "error">; id?: string; detail?: string }
  | { kind: "error"; id?: string; detail?: string };
export function notify(message: string, options: Options = {}) {
  const description = options.detail ? <ErrorDetail detail={options.detail} /> : undefined;
  if (options.kind === "error")
    toast.error(message, {
      id: options.id,
      duration: Number.POSITIVE_INFINITY,
      description,
    });
  else if (options.kind === "info")
    toast.info(message, { id: options.id, duration: 4000, description });
  else if (options.kind === "warning")
    toast.warning(message, { id: options.id, duration: 5000, description });
  else if (options.kind === "default")
    toast(message, { id: options.id, duration: 4000, description });
  else toast.success(message, { id: options.id, duration: 4000 });
}
export const appToast = {
  default: (message: string, options?: { id?: string; detail?: string }) =>
    notify(message, { ...options, kind: "default" }),
  info: (message: string, options?: { id?: string; detail?: string }) =>
    notify(message, { ...options, kind: "info" }),
  success: (message: string, options?: { id?: string }) =>
    notify(message, { ...options, kind: "success" }),
  warning: (message: string, options?: { id?: string; detail?: string }) =>
    notify(message, { ...options, kind: "warning" }),
  error: (message: string, options?: { id?: string; detail?: string }) =>
    notify(message, { ...options, kind: "error" }),
};
export function dismissNotice(id: string) {
  toast.dismiss(id);
}

const raised = new Map<string, string>();
export function notifyFailure(id: string, error: unknown, failed: Copy) {
  const lead = typeof failed === "string" ? failed : failed[displayLanguage()];
  const shown = errorText(error, failed);
  const text = shown.text.startsWith(lead) ? shown.text : `${lead} ${shown.text}`;
  if (raised.get(id) === text) return;
  raised.set(id, text);
  notify(text, { kind: "error", id, detail: shown.detail });
}
export function clearFailure(id: string) {
  if (raised.delete(id)) toast.dismiss(id);
}
export function useFailureToast(id: string, error: string | undefined, failed: Copy) {
  const message = typeof failed === "string" ? failed : failed[displayLanguage()];
  useEffect(() => {
    if (error) notifyFailure(id, error, message);
    return () => clearFailure(id);
  }, [id, error, message]);
}
