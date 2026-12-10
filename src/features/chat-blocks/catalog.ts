import { z } from "zod";
import { indexElements } from "../../../vendor/agent-kit-ui/src/graph.mjs";
import { type ResponseType, isResponseType } from "./response-types.ts";

const short = z.string().max(160);
const text = z.string().max(4000);
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
const id = z.string().min(1).max(100);
const tone = z.enum(["neutral", "info", "success", "warning", "error"]);
const obj = z.strictObject;
const webUrl = z
  .string()
  .max(2048)
  .refine((v) => {
    try {
      const url = new URL(v);
      return url.protocol === "https:" && !!url.hostname && !url.username && !url.password;
    } catch {
      return false;
    }
  }, "Expected an HTTPS URL without credentials");
const optionalDetail = z.string().max(400).optional();
const option = obj({ value: short, label: short });
export const chartSchema = obj({
  type: z.enum(["bar", "line"]),
  title: short,
  unit: short.optional(),
  data: z
    .array(obj({ label: short, value: z.number().finite().min(-1e12).max(1e12) }))
    .min(1)
    .max(40),
});
export const schemas = {
  Stack: obj({
    direction: z.enum(["horizontal", "vertical"]).default("vertical"),
    gap: z.enum(["small", "normal", "large"]).default("normal"),
  }),
  Card: obj({ title: short.optional() }),
  Heading: obj({ text: short }),
  Text: obj({ text, tone: z.enum(["normal", "muted"]).default("normal") }),
  Badge: obj({ text: short, tone: tone.default("neutral") }),
  Metric: obj({ label: short, value: short, detail: optionalDetail }),
  Divider: obj({}),
  Link: obj({ url: webUrl, label: short }),
  Chart: chartSchema,
  TodoBoard: obj({
    period: z.enum(["day", "week", "month"]).default("day"),
    date: z.iso.date().optional(),
    tag: id.optional(),
  }),
  Routine: obj({ id }),
  Bot: obj({ id }),
  BotTasks: obj({ id }),
  TextInput: obj({
    name,
    label: short,
    placeholder: short.optional(),
    initial: z.string().max(1000).default(""),
  }),
  SelectInput: obj({
    name,
    label: short,
    options: z.array(option).min(1).max(20),
    initial: short.optional(),
  }),
  Grid: obj({ columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(2) }),
  Tabs: obj({ labels: z.array(short).min(2).max(6) }),
  Details: obj({ summary: short, open: z.boolean().default(false) }),
  Callout: obj({ tone: tone.default("info"), title: short.optional(), text }),
  Code: obj({ language: short.optional(), code: z.string().max(8000) }),
  Table: obj({
    caption: short.optional(),
    columns: z
      .array(
        obj({
          key: name,
          label: short,
          align: z.enum(["left", "right", "center"]).default("left"),
        }),
      )
      .min(1)
      .max(8),
    rows: z.array(z.record(name, z.union([z.string().max(400), z.number().finite()]))).max(50),
  }),
  KeyValue: obj({
    items: z
      .array(obj({ label: short, value: z.string().max(400) }))
      .min(1)
      .max(20),
  }),
  List: obj({
    ordered: z.boolean().default(false),
    items: z
      .array(obj({ title: z.string().max(400), detail: optionalDetail, tone: tone.optional() }))
      .min(1)
      .max(30),
  }),
  Progress: obj({ label: short, value: z.number().min(0).max(100), detail: optionalDetail }),
  Steps: obj({
    items: z
      .array(
        obj({
          title: short,
          detail: optionalDetail,
          status: z.enum(["done", "current", "todo", "failed"]),
        }),
      )
      .min(1)
      .max(12),
  }),
  Timeline: obj({
    items: z
      .array(obj({ time: short, title: short, detail: optionalDetail }))
      .min(1)
      .max(20),
  }),
  Compare: obj({
    columns: z
      .array(
        obj({
          title: short,
          badge: short.optional(),
          points: z.array(z.string().max(200)).min(1).max(8),
        }),
      )
      .min(2)
      .max(4),
  }),
  Image: obj({ url: webUrl, alt: short, caption: short.optional() }),
  Choices: obj({
    options: z
      .array(obj({ label: short, prompt: text.min(1) }))
      .min(1)
      .max(4),
  }),
  RequestButton: obj({ label: short, prompt: text.min(1) }),
};
export type Kind = keyof typeof schemas;
export type UiNode = {
  [K in Kind]: { id: string; type: K; props: z.infer<(typeof schemas)[K]>; children: string[] };
}[Kind];
const rawNode = obj({ type: id, props: z.unknown(), children: z.array(id).max(60).default([]) });
const tree = obj({ root: id, elements: z.record(id, rawNode) });
const containers = new Set<Kind>(["Stack", "Card", "Grid", "Tabs", "Details"]);
export function parseUi(source: string) {
  if (source.length > 48000) throw Error("This view is too large.");
  const raw = tree.parse(JSON.parse(source));
  const entries = Object.entries(raw.elements);
  if (!entries.length || entries.length > 60) throw Error("A view requires 1–60 components.");
  const fields = new Set<string>();
  const nodes = entries.map(([id, node]) => {
    if (!Object.hasOwn(schemas, node.type)) throw Error("Unknown component.");
    const type = node.type as Kind;
    const parsed = {
      id,
      type,
      props: schemas[type].parse(node.props),
      children: node.children,
    } as UiNode;
    if (parsed.children.length && !containers.has(type))
      throw Error("Unexpected nested components.");
    if (parsed.type === "Tabs" && parsed.children.length !== parsed.props.labels.length)
      throw Error("Each tab needs a panel.");
    if (parsed.type === "SelectInput" || parsed.type === "TextInput") {
      const key = parsed.props.name;
      if (fields.has(key)) throw Error("Duplicate field name.");
      fields.add(key);
    }
    return parsed;
  });
  const graph = indexElements(nodes, { maxElements: 60, maxChildren: 60 });
  const visited = new Set<string>();
  function visit(id: string, depth: number) {
    const node = graph.byId.get(id);
    if (!node || visited.has(id) || depth > 8) throw Error("Invalid tree reference or depth.");
    visited.add(id);
    for (const child of node.children) visit(child, depth + 1);
  }
  visit(raw.root, 0);
  if (visited.size !== nodes.length) throw Error("Unexpected detached component.");
  return { root: raw.root, byId: graph.byId };
}
export type BlockPart = {
  kind:
    | "text"
    | "ui"
    | "chart"
    | "addon"
    | "calendar"
    | "browser-request"
    | "chrome-import"
    | ResponseType;
  value: string;
  offset: number;
};
const legacyBlockPrefixes = { "soffy-": "t2e-" } as const;
export function blockLanguage(language: string): string {
  for (const [legacy, current] of Object.entries(legacyBlockPrefixes))
    if (language.startsWith(legacy)) return current + language.slice(legacy.length);
  return language;
}
export function splitBlocks(source: string): BlockPart[] {
  const parts: BlockPart[] = [];
  let start = 0;
  const fences = /^```([^\n`\r]*)\r?\n([\s\S]*?)^```[ \t]*\r?$/gm;
  for (const match of source.matchAll(fences)) {
    const language = blockLanguage(match[1].trim());
    const prefix = /^t2e-(.+)$/.exec(language);
    const tag = prefix?.[1];
    const kind =
      language === "mermaid"
        ? "diagram"
        : language === "chart"
          ? "chart"
          : tag === "ui" ||
              tag === "chart" ||
              tag === "addon" ||
              tag === "calendar" ||
              tag === "browser-request" ||
              tag === "chrome-import"
            ? tag
            : tag && isResponseType(tag)
              ? tag
              : undefined;
    if (!kind) continue;
    if (match.index > start)
      parts.push({ kind: "text", value: source.slice(start, match.index), offset: start });
    parts.push({ kind, value: match[2].trim(), offset: match.index });
    start = match.index + match[0].length;
  }
  if (start < source.length)
    parts.push({ kind: "text", value: source.slice(start), offset: start });
  return parts;
}
