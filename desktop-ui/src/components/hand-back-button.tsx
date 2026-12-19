import { refreshBots } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { HAND_BACK_PROMPT } from "@/lib/session-status";
import { useAction } from "@/lib/use-action";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";

export function HandBackButton({
  botId,
  sessionId,
  projectId,
  title,
}: { botId: string; sessionId: string; projectId: string; title: string }) {
  const { busy, error, run } = useAction("");
  const [sent, setSent] = useState(false);
  const handBack = () =>
    void run(
      async () => {
        await call("bot_control", {
          projectId: "",
          operation: "run",
          input: {
            id: botId,
            sessionId,
            projectId,
            prompt: HAND_BACK_PROMPT,
            requestId: crypto.randomUUID(),
          },
        });
        setSent(true);
        refreshBots();
      },
      (cause) => errorMessage(cause, "다시 맡기지 못했어요."),
    );
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        type="button"
        title={`${title} 다시 맡기기`}
        disabled={busy || sent}
        onClick={handBack}
      >
        다시 맡기기
      </Button>
      <ErrorLine>{error}</ErrorLine>
    </>
  );
}
