import { ErrorLine } from "@/components/ui/error-line";
import { agentUiCatalog, parseAgentUi, requestFromUi } from "@/lib/agent-ui-catalog";
import { attemptSync } from "@/lib/attempt";
import { formatNumber } from "@/lib/format";
import { JSONUIProvider, Renderer, defineRegistry } from "@json-render/react";
import { Children, type ReactNode, createContext, useContext, useMemo, useState } from "react";
import { ChatLink } from "../chat-link";
import { JournalPanel } from "../journal-panel";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select } from "../ui/select";
import { StatusBadge } from "../ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { ChatBot } from "./bot";
import { ChatBotTasks } from "./bot-tasks";
import { ChatChart } from "./chart";
import { AgentDiagram } from "./lazy-diagram";
import { ChatRoutine } from "./routine";
import "./agent-ui.css";
import { withKeys } from "@/lib/keys";
function AgentTabs({ labels, children }: { labels: string[]; children?: ReactNode }) {
  const [index, setIndex] = useState(0);
  return (
    <Tabs
      className="agent-ui-tabs"
      value={String(index)}
      onValueChange={(v) => setIndex(Number(v))}
    >
      <TabsList>
        {withKeys(labels, (l) => l).map(({ key, item: l }, i) => (
          <TabsTrigger key={key} value={String(i)}>
            {l}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={String(index)}>{Children.toArray(children)[index]}</TabsContent>
    </Tabs>
  );
}
const View = createContext({
  projectId: "",
  sessionId: "",
  canExecute: false,
  fields: {} as Record<string, { label: string; value: string }>,
  setField: (_name: string, _label: string, _value: string) => {},
});
function cellClass(value: unknown, align: string) {
  const rightAlign = typeof value === "number" && align === "left";
  return `align-${rightAlign ? "right" : align}`;
}
function formatCell(value: unknown) {
  if (typeof value === "number") return formatNumber(value);
  return value === undefined ? "" : String(value);
}
const stepStates: Record<"done" | "current" | "todo" | "failed", { label: string; mark?: string }> =
  {
    done: { label: "완료", mark: "✓" },
    current: { label: "진행 중" },
    todo: { label: "예정" },
    failed: { label: "실패", mark: "!" },
  };
const { registry } = defineRegistry(agentUiCatalog, {
  components: {
    Stack: ({ props, children }) => (
      <div className={`agent-ui-stack ${props.direction} gap-${props.gap}`}>{children}</div>
    ),
    Card: ({ props, children }) => (
      <section className="agent-ui-card">
        {props.title && <h3>{props.title}</h3>}
        {children}
      </section>
    ),
    Heading: ({ props }) => <h3>{props.text}</h3>,
    Text: ({ props }) => <p className={props.tone === "muted" ? "muted" : ""}>{props.text}</p>,
    Badge: ({ props }) => <StatusBadge tone={props.tone}>{props.text}</StatusBadge>,
    Metric: ({ props }) => (
      <div className="agent-ui-metric">
        <span>{props.label}</span>
        <strong>{props.value}</strong>
        {props.detail && <small>{props.detail}</small>}
      </div>
    ),
    Divider: () => <hr />,
    Link: ({ props }) => {
      const ctx = useContext(View);
      return (
        <ChatLink href={props.url} projectId={ctx.projectId}>
          {props.label}
        </ChatLink>
      );
    },
    Chart: ({ props }) => <ChatChart chart={props} />,
    Diagram: ({ props }) => <AgentDiagram source={props.source} title={props.title} />,
    TodoBoard: ({ props }) => {
      const c = useContext(View);
      return (
        <JournalPanel
          org={props.tag}
          embedded
          presentation="brief"
          initialPeriod={props.period}
          initialDate={props.date}
          initialTag={props.tag}
          readOnly={!c.canExecute}
          projectId={c.projectId}
        />
      );
    },
    Routine: ({ props }) => {
      const c = useContext(View);
      return <ChatRoutine id={props.id} projectId={c.projectId} canExecute={c.canExecute} />;
    },
    Bot: ({ props }) => {
      const c = useContext(View);
      return <ChatBot id={props.id} projectId={c.projectId} canExecute={c.canExecute} />;
    },
    TextInput: ({ props }) => {
      const c = useContext(View);
      return (
        <label>
          {props.label}
          <Input
            size="sm"
            aria-label={props.label}
            maxLength={1000}
            placeholder={props.placeholder}
            value={c.fields[props.name]?.value ?? props.initial}
            onChange={(e) => c.setField(props.name, props.label, e.target.value)}
          />
        </label>
      );
    },
    SelectInput: ({ props }) => {
      const c = useContext(View);
      return (
        <Select
          label={props.label}
          value={c.fields[props.name]?.value ?? props.initial ?? ""}
          options={props.options}
          onValueChange={(v) => c.setField(props.name, props.label, v)}
        />
      );
    },
    Grid: ({ props, children }) => (
      <div className={`agent-ui-grid cols-${props.columns}`}>{children}</div>
    ),
    Tabs: ({ props, children }) => <AgentTabs labels={props.labels}>{children}</AgentTabs>,
    Details: ({ props, children }) => (
      <details className="agent-ui-details" open={props.open}>
        <summary>{props.summary}</summary>
        <div>{children}</div>
      </details>
    ),
    Callout: ({ props }) => (
      <div
        className={`agent-ui-callout ${props.tone}`}
        role={props.tone === "error" || props.tone === "warning" ? "alert" : undefined}
      >
        {props.title && <strong>{props.title}</strong>}
        <p>{props.text}</p>
      </div>
    ),
    Code: ({ props }) => (
      <pre className="agent-ui-code">
        <code>{props.code}</code>
      </pre>
    ),
    Table: ({ props }) => (
      <div className="agent-ui-table-wrap">
        <table className="agent-ui-table">
          {props.caption && <caption>{props.caption}</caption>}
          <thead>
            <tr>
              {props.columns.map((c) => (
                <th key={c.key} className={cellClass(props.rows[0]?.[c.key], c.align)}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {withKeys(props.rows, (r) => JSON.stringify(r)).map(({ key, item: r }) => (
              <tr key={key}>
                {props.columns.map((c) => (
                  <td key={c.key} className={cellClass(r[c.key], c.align)}>
                    {formatCell(r[c.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ),
    KeyValue: ({ props }) => (
      <dl className="agent-ui-kv">
        {withKeys(props.items, (it) => it.label).map(({ key, item: it }) => (
          <div key={key}>
            <dt>{it.label}</dt>
            <dd>{it.value}</dd>
          </div>
        ))}
      </dl>
    ),
    List: ({ props }) => {
      const Tag = props.ordered ? "ol" : "ul";
      return (
        <Tag className="agent-ui-list">
          {withKeys(props.items, (it) => it.title).map(({ key, item: it }) => (
            <li key={key}>
              <span className="agent-ui-list-title">
                {it.tone && <span className={`agent-ui-dot ${it.tone}`} aria-hidden="true" />}
                {it.title}
              </span>
              {it.detail && <small>{it.detail}</small>}
            </li>
          ))}
        </Tag>
      );
    },
    Progress: ({ props }) => (
      <div className="agent-ui-progress">
        <div className="agent-ui-progress-head">
          <span>{props.label}</span>
          <strong>{Math.round(props.value)}%</strong>
        </div>
        <progress
          className="agent-ui-progress-bar"
          aria-label={props.label}
          value={props.value}
          max={100}
        />
        {props.detail && <small>{props.detail}</small>}
      </div>
    ),
    Steps: ({ props }) => (
      <ol className="agent-ui-steps">
        {withKeys(props.items, (it) => it.title).map(({ key, item: it }, i) => (
          <li key={key} className={it.status}>
            <span className="agent-ui-step-mark" aria-hidden="true">
              {stepStates[it.status].mark ?? i + 1}
            </span>
            <div>
              <strong>{it.title}</strong>
              {it.detail && <small>{it.detail}</small>}
            </div>
            <span className="sr-only">{stepStates[it.status].label}</span>
          </li>
        ))}
      </ol>
    ),
    Timeline: ({ props }) => (
      <ol className="agent-ui-timeline">
        {withKeys(props.items, (it) => `${it.time}:${it.title}`).map(({ key, item: it }) => (
          <li key={key}>
            <time>{it.time}</time>
            <div>
              <strong>{it.title}</strong>
              {it.detail && <small>{it.detail}</small>}
            </div>
          </li>
        ))}
      </ol>
    ),
    Compare: ({ props }) => (
      <div className={`agent-ui-compare cols-${props.columns.length}`}>
        {withKeys(props.columns, (c) => c.title).map(({ key, item: c }) => (
          <section key={key} className="agent-ui-card">
            <header>
              <h3>{c.title}</h3>
              {c.badge && <StatusBadge tone="info">{c.badge}</StatusBadge>}
            </header>
            <ul>
              {withKeys(c.points, (p) => p).map(({ key, item: p }) => (
                <li key={key}>{p}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    ),
    Image: ({ props }) => (
      <figure className="agent-ui-image">
        <img src={props.url} alt={props.alt} loading="lazy" referrerPolicy="no-referrer" />
        {props.caption && <figcaption>{props.caption}</figcaption>}
      </figure>
    ),
    BotTasks: ({ props }) => <ChatBotTasks id={props.id} sessionId={useContext(View).sessionId} />,
    Choices: ({ props }) => {
      const c = useContext(View);
      const [picked, setPicked] = useState("");
      return (
        <div className="agent-ui-choices">
          {props.options.map((o) => (
            <Button
              key={o.label}
              variant={picked === o.label ? "default" : "outline"}
              disabled={!c.canExecute || !c.sessionId}
              onClick={() => {
                requestFromUi({ projectId: c.projectId, sessionId: c.sessionId, text: o.prompt });
                setPicked(o.label);
              }}
            >
              {o.label}
            </Button>
          ))}
          {picked && (
            <output data-inline="small">입력창에 넣었어요. 확인하고 전송해 주세요.</output>
          )}
        </div>
      );
    },
    RequestButton: ({ props }) => {
      const c = useContext(View);
      const [inserted, setInserted] = useState(false);
      return (
        <div className="agent-ui-request">
          <Button
            variant="outline"
            disabled={!c.canExecute || !c.sessionId}
            onClick={() => {
              const values = Object.values(c.fields)
                .map((f) => `${f.label}: ${f.value}`)
                .join("\n");
              requestFromUi({
                projectId: c.projectId,
                sessionId: c.sessionId,
                text: props.prompt + (values ? `\n\n${values}` : ""),
              });
              setInserted(true);
            }}
          >
            {props.label}
          </Button>
          {inserted && (
            <output data-inline="small">입력창에 넣었어요. 내용을 확인하고 전송해 주세요.</output>
          )}
        </div>
      );
    },
  },
});
export function ChatAgentUi({
  source,
  projectId,
  sessionId,
  canExecute,
}: { source: string; projectId: string; sessionId: string; canExecute: boolean }) {
  const parsed = useMemo(
    () =>
      attemptSync(
        () => {
          const spec = parseAgentUi(source);
          const initial = Object.fromEntries(
            Object.values(spec.elements)
              .filter((e) => ["TextInput", "SelectInput"].includes(e.type))
              .map((e) => [
                e.props.name as string,
                { label: e.props.label as string, value: (e.props.initial as string) || "" },
              ]),
          );
          return { spec, initial, error: "" };
        },
        () => ({
          spec: null,
          initial: {},
          error:
            "화면 구성을 확인하고 있어요. 작성이 끝난 뒤에도 표시되지 않으면 다시 작성해 달라고 요청해 주세요.",
        }),
      ),
    [source],
  );
  if (!parsed.spec) return <ErrorLine>{parsed.error}</ErrorLine>;
  return (
    <AgentUiContent
      key={source}
      spec={parsed.spec}
      initial={parsed.initial}
      projectId={projectId}
      sessionId={sessionId}
      canExecute={canExecute}
    />
  );
}
function AgentUiContent({
  spec,
  initial,
  projectId,
  sessionId,
  canExecute,
}: {
  spec: ReturnType<typeof parseAgentUi>;
  initial: Record<string, { label: string; value: string }>;
  projectId: string;
  sessionId: string;
  canExecute: boolean;
}) {
  const [fields, setFields] = useState(initial);
  return (
    <View.Provider
      value={{
        projectId,
        sessionId,
        canExecute,
        fields,
        setField: (name, label, value) =>
          setFields((old) => ({ ...old, [name]: { label, value } })),
      }}
    >
      <div className="chat-block agent-ui">
        <JSONUIProvider registry={registry}>
          <Renderer spec={spec} registry={registry} />
        </JSONUIProvider>
      </div>
    </View.Provider>
  );
}
