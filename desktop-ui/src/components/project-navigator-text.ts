import type { Text } from "@/features/organizations/language";

export function deleteQuestion(t: Text, count: number) {
  return count === 1
    ? t(
        "Delete 1 chosen chat from T2E? Deleted chats can't be restored. Project files, saved project memory and the original Claude and Codex records stay.",
        "선택한 대화 1개를 티투이에서 삭제할까요? 삭제한 대화는 복원할 수 없어요. 프로젝트 파일·저장한 프로젝트 기억·원래 Claude와 Codex의 기록은 남아요.",
      )
    : t(
        "Delete {count} chosen chats from T2E? Deleted chats can't be restored. Project files, saved project memory and the original Claude and Codex records stay.",
        "선택한 대화 {count}개를 티투이에서 삭제할까요? 삭제한 대화는 복원할 수 없어요. 프로젝트 파일·저장한 프로젝트 기억·원래 Claude와 Codex의 기록은 남아요.",
        { count },
      );
}
