import { type Copy, displayLanguage, errorText } from "@/lib/error-text";
import { Toaster as Sonner, toast } from "sonner";
import { ErrorDetail } from "./error-line";
import "./toast.css";

export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      closeButton
      visibleToasts={3}
      toastOptions={{ className: "ui-toast" }}
    />
  );
}

type Options = { kind?: "done"; id?: string } | { kind: "error"; id: string; detail?: string };
export function notify(message: string, options: Options = {}) {
  if (options.kind === "error")
    toast.error(message, {
      id: options.id,
      duration: Number.POSITIVE_INFINITY,
      description: options.detail ? <ErrorDetail detail={options.detail} /> : undefined,
    });
  else toast.success(message, { id: options.id, duration: 4000 });
}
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
