import type { Text } from "@/features/organizations/language";
import { ALL, tagLabel } from "@/lib/orgs";

export type VaultMode = "accounts" | "secrets";

export const failedVault = { en: "Could not load the vault.", ko: "금고를 불러오지 못했어요." };
export const failedVaultWork = {
  en: "Could not finish the vault task.",
  ko: "금고 작업을 마치지 못했어요.",
};

export const vaultOrgName = (t: Text, value?: string) =>
  value === ALL ? t("All", "전체") : value && tagLabel(value);

export function vaultText(t: Text, mode: VaultMode) {
  if (mode === "secrets")
    return {
      add: t("Add stored item", "보관 항목 추가"),
      edit: t("Edit stored item", "보관 항목 수정"),
      addThis: t("Add this stored item", "이 보관 항목 추가"),
      heading: (count: number) => t("Stored items {count}", "보관 항목 {count}", { count }),
      manage: t("Manage stored items", "보관함 관리"),
      manageHint: t(
        "Keys and passwords are saved in the T2E encrypted vault on this Mac.",
        "키와 비밀번호는 이 Mac의 티투이 암호화 금고에 저장해요.",
      ),
    };
  return {
    add: t("Add account", "계정 등록"),
    edit: t("Edit account", "계정 수정"),
    addThis: t("Add this account", "이 계정 등록"),
    heading: (count: number) => t("Accounts {count}", "계정 {count}", { count }),
    manage: t("Manage sign-ins", "로그인 관리"),
    manageHint: t(
      "Manage accounts and connection status for each service.",
      "서비스별 계정과 연결 상태를 관리해요.",
    ),
  };
}

export function emptyAccountMessage(
  t: Text,
  search: string,
  showArchived: boolean,
  mode: VaultMode,
) {
  if (search) return t("No results.", "검색 결과가 없어요.");
  if (showArchived) return t("No archived items.", "보관한 항목이 없어요.");
  if (mode === "secrets") return t("No saved keys or passwords.", "저장한 키나 비밀번호가 없어요.");
  return t(
    "No accounts yet. Add one, or find existing sign-ins in Manage sign-ins.",
    "등록된 계정이 없어요. 추가하거나 로그인 관리에서 기존 로그인을 찾아보세요.",
  );
}

export const vaultNotes = (t: Text) => ({
  macStore: t(
    "Saving accounts and keys and checking sign-ins are available in the T2E Mac app.",
    "계정과 키 저장, 로그인 확인은 T2E Mac 앱에서 이용해 주세요.",
  ),
  allTags: t(
    "You are viewing accounts of every account tag. To add an account, choose an account tag on this screen.",
    "모든 계정 태그의 계정을 보고 있습니다. 계정을 등록하려면 이 화면에서 계정 태그를 선택하세요.",
  ),
  browserNote: t(
    "Opening the browser does not guarantee being signed in or automated control. Adding an account does not switch the account agents run with.",
    "브라우저 열기는 로그인 상태나 자동 조작을 보장하지 않습니다. 계정을 등록해도 에이전트의 실행 계정이 자동 전환되지는 않습니다.",
  ),
  macAccounts: t(
    "Adding accounts and checking sign-ins are available in the T2E Mac app.",
    "계정 등록과 로그인 확인은 T2E Mac 앱에서 이용해 주세요.",
  ),
  chooseTag: t(
    "To add an account, choose an account tag on this screen.",
    "계정을 추가하려면 이 화면에서 계정 태그를 선택하세요.",
  ),
  browserAccount: t(
    "Browser accounts keep only identifying details. Passwords and browser cookies are not copied.",
    "브라우저 계정은 구분 정보를 보관합니다. 비밀번호나 브라우저 쿠키를 복사하지 않습니다.",
  ),
  findSignIns: t(
    "Use ‘Find sign-ins’ to bring in accounts from this Mac.",
    "‘로그인 찾기’로 이 Mac의 계정을 불러올 수 있어요.",
  ),
  nameAccounts: t(
    "Give each account a name to tell them apart.",
    "계정마다 이름을 붙여 구분할 수 있어요.",
  ),
});
