import { useText } from "@/features/organizations/language";
import { ArrowDown } from "lucide-react";
import { Button } from "./ui/button";
import "./latest-message-button.css";

export function LatestMessageButton({
  onClick,
  className = "",
}: { onClick: () => void; className?: string }) {
  const t = useText();
  return (
    <span className={`latest-message-button ${className}`}>
      <Button
        variant="ghost"
        size="icon"
        type="button"
        onClick={onClick}
        aria-label={t("Go to the latest message", "최신 메시지로 이동")}
      >
        <ArrowDown aria-hidden="true" />
      </Button>
    </span>
  );
}
