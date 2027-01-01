import type { Dispatch, SetStateAction } from "react";
import type { UiRequest } from "./agent-ui-catalog";
import { updateDraft } from "./draft-storage";
import { signals } from "./signals";
export function useUiRequest(
  projectId: string | undefined,
  sessionId: string | undefined,
  target: string | Dispatch<SetStateAction<string>>,
) {
  signals.uiRequest.useOn((detail) => {
    const d = detail as UiRequest | undefined;
    if (
      !d ||
      d.projectId !== projectId ||
      d.sessionId !== sessionId ||
      typeof d.text !== "string" ||
      d.text.length > 20000
    )
      return;
    const append = (old: string) => (old.trim() ? `${old}\n\n${d.text}` : d.text);
    if (typeof target === "string") updateDraft(target, append);
    else target(append);
  });
}
