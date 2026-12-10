import { invoke } from "@tauri-apps/api/core";
import { parseInboxRule } from "./rules";
export async function runInboxChat(input: string, organization?: string | null, ko = false) {
  const rule = parseInboxRule(input);
  if (!rule) return null;
  if (!organization)
    return ko
      ? "알림 규칙을 적용할 조직을 골라 주세요."
      : "Choose an organization for this notification rule.";
  if ("missing" in rule)
    return ko ? "숨길 채널 이름을 알려 주세요." : "Which channel should the rule hide?";
  await invoke("inbox_action", { request: { kind: "rule", organization, ...rule } });
  window.dispatchEvent(new CustomEvent("t2e:notice-change", { detail: organization }));
  return ko ? `알림 규칙을 저장했어요 · ${rule.term}` : `Saved notification rule · ${rule.term}`;
}
