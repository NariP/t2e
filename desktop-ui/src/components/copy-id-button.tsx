import { ignoreOptional } from "@/lib/error-text";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
export function CopyIdButton({ id, label }: { id: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(t);
  }, [done]);
  if (!id) return null;
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      type="button"
      className="copy-id-button"
      aria-label={done ? `${label} 복사됨` : `${label} 복사`}
      title={done ? "복사했어요" : `${label} 복사 · ${id}`}
      onClick={(e) => {
        e.stopPropagation();
        ignoreOptional(navigator.clipboard.writeText(id).then(() => setDone(true)));
      }}
    >
      {done ? <Check size={12} /> : <Copy size={12} />}
    </Button>
  );
}
