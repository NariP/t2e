import type { Text } from "@/features/organizations/language";

type PromptState = {
  execute: boolean;
  projectId: string;
  archived?: boolean;
  assistant?: boolean;
};

export function remotePromptPlaceholder(t: Text, state: PromptState) {
  if (!state.execute) return t("Connected as view only", "조회 전용으로 연결되어 있어요");
  if (!state.projectId)
    return t(
      "Open a chat or choose a project first",
      "대화를 열거나 프로젝트를 먼저 선택해 주세요",
    );
  if (state.archived)
    return t(
      "Archived chat · Restore it to keep asking",
      "보관된 대화예요 · 복원하면 이어서 요청할 수 있어요",
    );
  return state.assistant
    ? t("Tell T2E what to do", "T2E에게 할 일을 알려주세요")
    : t("Ask a follow-up", "이어서 요청하세요");
}

export function remoteSkillSendError(t: Text, loading: boolean, error: string) {
  if (loading)
    return t(
      "Checking installed skills. Send it again in a moment.",
      "설치된 스킬을 확인 중이에요. 잠시 후 다시 보내 주세요.",
    );
  return error || t("No matching command or skill.", "일치하는 명령어나 스킬이 없어요.");
}

export function remoteSendFailure(t: Text, rejected: boolean) {
  return rejected
    ? t("The Mac didn't accept this request.", "Mac이 이 요청을 받지 않았어요.")
    : t("The Mac didn't confirm it was sent.", "Mac의 전송 확인을 받지 못했어요.");
}
