import { CopyButton } from "@/components/copy-button";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { appToast } from "./ui/toast";

export function CopyIdButton({ id, label }: { id: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(t);
  }, [done]);
  if (!id) return null;
  return (
    <CopyButton
      variant="ghost"
      size="icon"
      className="copy-id-button"
      aria-label={done ? `${label} 복사됨` : `${label} 복사`}
      title={done ? "복사했어요" : `${label} 복사 · ${id}`}
      text={id}
      stopPropagation
      onCopied={() => setDone(true)}
      onFailure={() => appToast.error("복사하지 못했어요.")}
    >
      {done ? <Check /> : <Copy />}
    </CopyButton>
  );
}
