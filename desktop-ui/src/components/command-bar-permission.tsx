import { Button } from "@/components/ui/button";
import { useText } from "@/features/organizations/language";
import { CircleAlert } from "lucide-react";

export function CommandBarPermission({
  busy,
  onOpen,
}: {
  busy: boolean;
  onOpen: () => void;
}) {
  const text = useText();
  const name = text("Accessibility permission needed", "손쉬운 사용 권한이 필요해요");
  return (
    <div className="flex min-h-7 items-center gap-1 px-1" data-permission>
      <span role="img" aria-label={name} title={name} className="flex h-4">
        <CircleAlert className="size-4 shrink-0 text-status-warning" />
      </span>
      <span className="min-w-0 flex-1 truncate text-xs leading-4 font-medium">{name}</span>
      <span className="flex text-xs">
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-label={text("Open Accessibility Settings", "손쉬운 사용 설정 열기")}
          disabled={busy}
          onClick={onOpen}
        >
          {text("Open Settings", "설정 열기")}
        </Button>
      </span>
    </div>
  );
}
