import { ArrowDown } from "lucide-react";
import { Button } from "./ui/button";
import "./latest-message-button.css";

export function LatestMessageButton({
  onClick,
  className = "",
}: { onClick: () => void; className?: string }) {
  return (
    <Button
      variant="outline"
      size="icon"
      type="button"
      className={`latest-message-button ${className}`}
      onClick={onClick}
      aria-label="최신 메시지로 이동"
    >
      <ArrowDown size={20} aria-hidden="true" />
    </Button>
  );
}
