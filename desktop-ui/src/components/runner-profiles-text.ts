import type { Text } from "@/features/organizations/language";

export function orgOptions(t: Text, orgs: { id: string; name: string }[]) {
  return [
    { value: "", label: t("No organization shown", "조직 표시 없음") },
    ...orgs.map((o) => ({ value: o.id, label: o.name })),
  ];
}

export const profileFailed = {
  create: { en: "Could not add the profile.", ko: "프로필을 추가하지 못했어요." },
  activate: { en: "Could not switch the profile.", ko: "프로필을 전환하지 못했어요." },
  rename: { en: "Could not rename the profile.", ko: "프로필 이름을 바꾸지 못했어요." },
  logout: { en: "Could not sign out of the profile.", ko: "프로필을 로그아웃하지 못했어요." },
  remove: { en: "Could not delete the profile.", ko: "프로필을 삭제하지 못했어요." },
  login: { en: "Could not start signing in.", ko: "프로필 로그인을 시작하지 못했어요." },
};
