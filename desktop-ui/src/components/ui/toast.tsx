import { Toaster as Sonner, toast } from "sonner";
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

type Kind = "done" | "error";
export function notify(message: string, options: { kind?: Kind; id?: string } = {}) {
  const { kind = "done", id } = options;
  if (kind === "error") toast.error(message, { id, duration: Number.POSITIVE_INFINITY });
  else toast.success(message, { id, duration: 4000 });
}
export function dismissNotice(id: string) {
  toast.dismiss(id);
}
