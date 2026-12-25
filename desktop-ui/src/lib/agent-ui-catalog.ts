import { type Spec, defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";
import { chartSchema, validateDiagram } from "./chat-blocks.ts";
import { ALL, SCOPES } from "./orgs.ts";
import { signals } from "./signals.ts";
import { textError } from "./translation.ts";
const text = z.string().max(4000);
const short = z.string().max(160);
const id = z.string().min(1).max(100);
const field = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/);
export const uiComponents = {
  Stack: {
    props: z
      .object({
        direction: z.enum(["vertical", "horizontal"]).default("vertical"),
        gap: z.enum(["small", "normal", "large"]).default("normal"),
      })
      .strict(),
    description: "Group child components; horizontal wraps on narrow screens.",
  },
  Card: {
    props: z.object({ title: short.optional() }).strict(),
    description: "T2E surface with a subtle border and elevation.",
  },
  Heading: { props: z.object({ text: short }).strict(), description: "Section title." },
  Text: {
    props: z.object({ text, tone: z.enum(["normal", "muted"]).default("normal") }).strict(),
    description: "Readable plain text. No HTML.",
  },
  Badge: {
    props: z
      .object({
        text: short,
        tone: z.enum(["success", "info", "warning", "error", "neutral"]).default("neutral"),
      })
      .strict(),
    description: "Status with an explicit text label.",
  },
  Metric: {
    props: z.object({ label: short, value: short, detail: short.optional() }).strict(),
    description: "A measured value with its meaning; never invent statistics.",
  },
  Divider: { props: z.object({}).strict(), description: "Separate adjacent groups sparingly." },
  Link: {
    props: z.object({ label: short, url: z.string().url().max(2000) }).strict(),
    description: "A user-clicked source link, routed through the current project.",
  },
  Chart: { props: chartSchema, description: "A small chart from verified numeric data." },
  Diagram: {
    props: z
      .object({
        source: z.string().min(1).max(20000),
        title: short.optional(),
      })
      .strict(),
    description:
      "Mermaid architecture, flow, or sequence diagram (flowchart, graph, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram, gantt, pie, mindmap, timeline). Draw flows left to right (LR) with at most 6 short-label steps so one screen shows all of it; put details in the text. No links, HTML, or styling directives.",
  },
  TodoBoard: {
    props: z
      .object({
        period: z.enum(["day", "week", "month"]),
        date: z.iso.date().optional(),
        tag: z.enum(SCOPES).default(ALL),
      })
      .strict(),
    description:
      "Live saved tasks presented as a vertical daily brief, not a kanban board. Includes completion and source actions. Never saves model-invented rows.",
  },
  Routine: {
    props: z.object({ id }).strict(),
    description: "Existing routine ID from routines; permission-checked controls.",
  },
  Bot: {
    props: z.object({ id }).strict(),
    description: "Existing bot or proposal ID from bots/bot_propose; real confirmation card.",
  },
  TextInput: {
    props: z
      .object({
        name: field,
        label: short,
        placeholder: short.optional(),
        initial: z.string().max(1000).default(""),
      })
      .strict(),
    description: "Local editable answer; no automatic submission.",
  },
  SelectInput: {
    props: z
      .object({
        name: field,
        label: short,
        options: z
          .array(z.object({ value: short, label: short }).strict())
          .min(1)
          .max(20),
        initial: short.optional(),
      })
      .strict(),
    description: "Local choice input.",
  },
  RequestButton: {
    props: z.object({ label: short, prompt: z.string().min(1).max(4000) }).strict(),
    description:
      "Copies the requested instruction plus edited fields into this conversation composer. User sends it; never executes automatically.",
  },
  Grid: {
    props: z
      .object({ columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(2) })
      .strict(),
    description:
      "Responsive grid of children (e.g. Metric cards). Collapses to one column on narrow screens.",
  },
  Tabs: {
    props: z.object({ labels: z.array(short).min(2).max(6) }).strict(),
    description: "Tabbed panels: one child per label, in order.",
  },
  Details: {
    props: z.object({ summary: short, open: z.boolean().default(false) }).strict(),
    description: "Collapsible section for secondary detail.",
  },
  Callout: {
    props: z
      .object({
        tone: z.enum(["info", "success", "warning", "error"]).default("info"),
        title: short.optional(),
        text,
      })
      .strict(),
    description: "Highlighted note: warning, decision needed, result.",
  },
  Code: {
    props: z
      .object({ code: z.string().max(8000), language: z.string().max(24).optional() })
      .strict(),
    description: "Monospace code or command.",
  },
  Table: {
    props: z
      .object({
        caption: short.optional(),
        columns: z
          .array(
            z
              .object({
                key: field,
                label: short,
                align: z.enum(["left", "right", "center"]).default("left"),
              })
              .strict(),
          )
          .min(1)
          .max(8),
        rows: z.array(z.record(z.string(), z.union([z.string().max(400), z.number()]))).max(50),
      })
      .strict(),
    description: "Comparison or record table. Numbers right-aligned.",
  },
  KeyValue: {
    props: z
      .object({
        items: z
          .array(z.object({ label: short, value: z.string().max(400) }).strict())
          .min(1)
          .max(20),
      })
      .strict(),
    description: "Key facts as label: value pairs.",
  },
  List: {
    props: z
      .object({
        ordered: z.boolean().default(false),
        items: z
          .array(
            z
              .object({
                title: z.string().max(400),
                detail: z.string().max(400).optional(),
                tone: z.enum(["success", "info", "warning", "error", "neutral"]).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(30),
      })
      .strict(),
    description: "Readable list with optional detail and status tone.",
  },
  Progress: {
    props: z
      .object({ label: short, value: z.number().min(0).max(100), detail: short.optional() })
      .strict(),
    description: "Percent progress of a measured quantity.",
  },
  Steps: {
    props: z
      .object({
        items: z
          .array(
            z
              .object({
                title: short,
                detail: z.string().max(400).optional(),
                status: z.enum(["done", "current", "todo", "failed"]),
              })
              .strict(),
          )
          .min(1)
          .max(12),
      })
      .strict(),
    description: "Multi-step work status: done / current / todo / failed.",
  },
  Timeline: {
    props: z
      .object({
        items: z
          .array(
            z
              .object({ time: short, title: short, detail: z.string().max(400).optional() })
              .strict(),
          )
          .min(1)
          .max(20),
      })
      .strict(),
    description: "Dated events, schedule or history in order.",
  },
  Compare: {
    props: z
      .object({
        columns: z
          .array(
            z
              .object({
                title: short,
                badge: short.optional(),
                points: z.array(z.string().max(200)).min(1).max(8),
              })
              .strict(),
          )
          .min(2)
          .max(4),
      })
      .strict(),
    description: "Side-by-side options with key points.",
  },
  Image: {
    props: z
      .object({ url: z.string().url().max(2000), alt: short, caption: short.optional() })
      .strict(),
    description: "An https image the user can see (screenshots, references).",
  },
  BotTasks: {
    props: z.object({ id }).strict(),
    description: "Live task board of an existing bot ID (delegated conversations and status).",
  },
  Choices: {
    props: z
      .object({
        options: z
          .array(z.object({ label: short, prompt: z.string().min(1).max(2000) }).strict())
          .min(1)
          .max(4),
      })
      .strict(),
    description: "Suggested next steps; a click puts the prompt in the composer. Never auto-sends.",
  },
};
export const uiContainers = ["Card", "Stack", "Grid", "Tabs", "Details"];
export const agentUiCatalog = defineCatalog(schema, { components: uiComponents, actions: {} });
export function parseAgentUi(source: string): Spec {
  if (source.length > 48000)
    throw textError((t) =>
      t(
        "The screen is too large. Split it up to show it.",
        "화면이 너무 커요. 나누어서 표시해 주세요.",
      ),
    );
  const raw = JSON.parse(source);
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some((k) => !["root", "elements"].includes(k))
  )
    throw textError((t) =>
      t("This screen format isn't supported.", "지원하는 화면 형식이 아니에요."),
    );
  const nodes = raw.elements;
  if (
    !nodes ||
    typeof nodes !== "object" ||
    Array.isArray(nodes) ||
    Object.keys(nodes).length > 60 ||
    !Object.hasOwn(nodes, raw.root)
  )
    throw textError((t) => t("Check the screen's elements.", "화면 구성 요소를 확인하세요."));
  const visited = new Set<string>();
  const fields = new Set<string>();
  function visit(key: string, depth: number) {
    if (depth > 8 || visited.has(key) || !Object.hasOwn(nodes, key))
      throw textError((t) =>
        t(
          "The screen loops or uses the same element twice.",
          "화면이 순환하거나 같은 요소를 중복 사용했어요.",
        ),
      );
    visited.add(key);
    const n = nodes[key];
    if (
      !n ||
      Object.keys(n).some((k) => !["type", "props", "children"].includes(k)) ||
      !Object.hasOwn(uiComponents, n.type)
    )
      throw textError((t) =>
        t("This screen element isn't allowed.", "허용하지 않은 화면 요소예요."),
      );
    const type = n.type as keyof typeof uiComponents;
    n.props = uiComponents[type].props.parse(n.props);
    if (type === "Diagram") n.props.source = validateDiagram(n.props.source);
    if (type === "Link" && !/^https?:\/\//.test(n.props.url))
      throw textError((t) =>
        t("Only web source addresses can be linked.", "웹 원문 주소만 연결할 수 있어요."),
      );
    if (type === "TextInput" || type === "SelectInput") {
      if (fields.has(n.props.name))
        throw textError((t) => t("An input name is used twice.", "입력 이름이 중복돼요."));
      fields.add(n.props.name);
    }
    if (n.children !== undefined && !Array.isArray(n.children))
      throw textError((t) => t("Child element format error.", "하위 요소 형식 오류"));
    if (n.children?.length && !uiContainers.includes(type))
      throw textError((t) =>
        t(
          "Other elements can't go inside this element.",
          "이 요소 안에 다른 요소를 넣을 수 없어요.",
        ),
      );
    if (type === "Tabs" && n.children?.length !== n.props.labels.length)
      throw textError((t) =>
        t(
          "The tab names and tab contents don't match in number.",
          "탭 이름과 탭 내용 수가 달라요.",
        ),
      );
    if (type === "Image" && !/^https:\/\//.test(n.props.url))
      throw textError((t) =>
        t("Only https images can be shown.", "https 이미지만 표시할 수 있어요."),
      );
    n.children ??= [];
    for (const child of n.children) {
      if (typeof child !== "string")
        throw textError((t) => t("Child element ID error.", "하위 요소 ID 오류"));
      visit(child, depth + 1);
    }
  }
  visit(raw.root, 0);
  if (visited.size !== Object.keys(nodes).length)
    throw textError((t) =>
      t("Some hidden elements aren't connected.", "연결되지 않은 숨은 요소가 있어요."),
    );
  const result = agentUiCatalog.validate(raw);
  if (!result.success)
    throw textError((t) => t("Check the screen data format.", "화면 데이터 형식을 확인하세요."));
  return result.data as Spec;
}
export type UiRequest = { projectId: string; sessionId: string; text: string };
export function requestFromUi(request: UiRequest) {
  signals.uiRequest.send(request);
}
