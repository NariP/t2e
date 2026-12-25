import { z } from "zod";
import { SCOPES } from "./orgs.ts";
import { textError } from "./translation.ts";

const point = z
  .object({
    label: z.string().trim().min(1).max(120),
    value: z.number().finite().min(-1e12).max(1e12),
  })
  .strict();
export const chartSchema = z
  .object({
    type: z.enum(["bar", "line"]),
    title: z.string().trim().min(1).max(160),
    unit: z.string().max(24).optional(),
    data: z.array(point).min(1).max(40),
  })
  .strict();
export type ChatChartData = z.infer<typeof chartSchema>;
export const journalReferenceSchema = z
  .object({
    period: z.enum(["day", "week", "month"]).default("day"),
    date: z.iso.date().optional(),
    tag: z.enum(SCOPES).optional(),
  })
  .strict();
export const routineReferenceSchema = z.object({ id: z.string().trim().min(1).max(100) }).strict();
const legacyBlockPrefixes = { "soffy-": "t2e-" } as const;
export function blockLanguage(language: string): string {
  for (const [legacy, current] of Object.entries(legacyBlockPrefixes))
    if (language.startsWith(legacy)) return current + language.slice(legacy.length);
  return language;
}
export function parseBlock<T>(schema: z.ZodType<T>, source: string): T {
  if (source.length > 20000)
    throw textError((t) =>
      t(
        "The content is too long. Split it into blocks.",
        "내용이 너무 길어요. 블록을 나눠 주세요.",
      ),
    );
  return schema.parse(JSON.parse(source));
}
export function cardReference(source: string): string | null {
  try {
    return parseBlock(routineReferenceSchema, source).id;
  } catch {
    return null;
  }
}
export function validateDiagram(source: string): string {
  if (source.length > 20000 || source.split("\n").length > 250)
    throw textError((t) =>
      t(
        "The diagram is too large. Split it up to show it.",
        "도식이 너무 커요. 나누어서 표시해 주세요.",
      ),
    );
  const breaks = /<br\s*\/?>/gi;
  if (
    /%%\s*\{|^\s*---|\bclick\s|<\/?[a-z]|(?:https?|javascript|data):|@\{|\burl\s*\(|@import|^\s*(?:style|classDef|linkStyle)\s/im.test(
      source.replace(breaks, " "),
    )
  )
    throw textError((t) =>
      t(
        "Diagrams can't hold links, HTML or settings.",
        "도식에는 링크·HTML·설정을 넣을 수 없어요.",
      ),
    );
  if (
    !/^\s*(?:flowchart|graph|sequenceDiagram|stateDiagram-v2|classDiagram|erDiagram|gantt|pie|mindmap|timeline)\b/.test(
      source,
    )
  )
    throw textError((t) =>
      t(
        "Check the diagram type. It must start with flowchart, sequenceDiagram or similar.",
        "도식 종류를 확인해 주세요. flowchart, sequenceDiagram 등으로 시작해야 해요.",
      ),
    );
  return source.replace(breaks, "<br/>");
}
export function chartDomain(data: ChatChartData["data"]) {
  const min = Math.min(0, ...data.map((p) => p.value));
  const max = Math.max(0, ...data.map((p) => p.value));
  return { min, max: max === min ? min + 1 : max };
}
