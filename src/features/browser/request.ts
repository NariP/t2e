import { z } from "zod";
import { attemptSync } from "../../lib/attempt";

export const browserSteps = {
  inspect: ["Review page details", "페이지 정보 검토"],
  scroll: ["Scroll on the page", "페이지 스크롤"],
  navigate: ["Review a link", "링크 검토"],
  search: ["Fill a search field", "검색창 입력"],
  button: ["Review a page button", "페이지 버튼 검토"],
  chooseFile: ["Choose an attachment", "첨부 파일 선택"],
  publish: ["Review publication", "게시 검토"],
} as const;
export type BrowserStep = keyof typeof browserSteps;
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
    label: z.enum(["Show details", "More details", "Next", "자세히", "다음"]).optional(),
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
