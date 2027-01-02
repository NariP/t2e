import { attemptSync } from "@/lib/attempt";
import { words } from "@/lib/recognition";
import { z } from "zod";

export const browserSteps = {
  inspect: { en: "Review page details", ko: "페이지 정보 검토" },
  scroll: { en: "Scroll on the page", ko: "페이지 스크롤" },
  navigate: { en: "Review a link", ko: "링크 검토" },
  search: { en: "Fill a search field", ko: "검색창 입력" },
  button: { en: "Review a page button", ko: "페이지 버튼 검토" },
  chooseFile: { en: "Choose an attachment", ko: "첨부 파일 선택" },
  publish: { en: "Review publication", ko: "게시 검토" },
} as const;
const url = z
  .string()
  .max(2048)
  .url()
  .refine((value) => {
    const parsed = URL.parse(value);
    return parsed?.protocol === "https:" && !parsed.username && !parsed.password;
  });
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("inspect"), url }),
  z.strictObject({
    action: z.literal("scroll"),
    url,
    direction: z.enum(["up", "down"]).optional(),
  }),
  z.strictObject({ action: z.literal("navigate"), url, target: url.optional() }),
  z.strictObject({
    action: z.literal("search"),
    url,
    text: z.string().trim().min(1).max(256).optional(),
  }),
  z.strictObject({
    action: z.literal("button"),
    url,
    label: z.enum(words("detail_buttons")).optional(),
  }),
  z.strictObject({ action: z.literal("chooseFile"), url }),
  z.strictObject({ action: z.literal("publish"), url }),
]);
export type BrowserRequest = z.infer<typeof request>;
export function parseBrowserRequest(source: string) {
  if (source.length > 4096) return null;
  return attemptSync(
    () => request.safeParse(JSON.parse(source)).data ?? null,
    () => null,
  );
}
