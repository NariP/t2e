import { CopyButton } from "@/components/copy-button";
import { useText } from "@/features/organizations/language";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { appToast } from "./ui/toast";

export function CopyIdButton({ id, label }: { id: string; label: string }) {
  const t = useText();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  if (!id) return null;
  return (
    <CopyButton
      variant="ghost"
      size="icon"
      className="copy-id-button"
      aria-label={
        done
          ? t("{label} copied", "{label} 복사됨", { label })
          : t("Copy {label}", "{label} 복사", { label })
      }
      title={
        done
          ? t("Copied", "복사했어요")
          : t("Copy {label} · {id}", "{label} 복사 · {id}", { label, id })
      }
      text={id}
      stopPropagation
      onCopied={() => setDone(true)}
      onFailure={() => appToast.error(t("Could not copy.", "복사하지 못했어요."))}
    >
      {done ? <Check /> : <Copy />}
    </CopyButton>
  );
}
