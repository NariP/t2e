import { invoke } from "@tauri-apps/api/core";
import { useMemo, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Chart } from "./Chart";
import { SavedReference, type Scope } from "./References";
import { type UiNode, parseUi } from "./catalog";

type Form = { label: string; value: string };
function ordered<T>(values: T[]) {
  const occurrences = new Map<string, number>();
  return values.map((value) => {
    const raw = JSON.stringify(value);
    const n = occurrences.get(raw) ?? 0;
    occurrences.set(raw, n + 1);
    return { value, key: `${raw}:${n}` };
  });
}
function Tabs({ labels, children }: { labels: string[]; children: React.ReactNode[] }) {
  const [selected, setSelected] = useState(0);
  return (
    <section>
      <div>
        {ordered(labels).map(({ value, key }, i) => (
          <Button key={key} aria-pressed={i === selected} onClick={() => setSelected(i)}>
            {value}
          </Button>
        ))}
      </div>
      {children[selected]}
    </section>
  );
}
function ExternalMedia({
  node,
  scope,
}: { node: Extract<UiNode, { type: "Link" | "Image" }>; scope: Scope }) {
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState("");
  if (node.type === "Image")
    return (
      <figure>
        {opened ? (
          <img
            src={node.props.url}
            alt={node.props.alt}
            referrerPolicy="no-referrer"
            loading="lazy"
            onError={() => setError("Could not load this image.")}
          />
        ) : (
          <Button onClick={() => setOpened(true)}>View image · {node.props.alt}</Button>
        )}
        {node.props.caption && <figcaption>{node.props.caption}</figcaption>}
        {error && <p role="alert">{error}</p>}
      </figure>
    );
  return (
    <>
      <Button
        disabled={!scope.organization}
        onClick={() =>
          void invoke("chrome_open_url", {
            organizationId: scope.organization,
            profileId: null,
            url: node.props.url,
          }).catch((e) => setError(String(e)))
        }
      >
        {node.props.label}
      </Button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function AgentView({
  source,
  scope,
  onDraft,
}: { source: string; scope: Scope; onDraft?: (value: string) => void }) {
  const graph = useMemo(() => {
    try {
      return parseUi(source);
    } catch {
      return null;
    }
  }, [source]);
  const [fields, setFields] = useState<Record<string, Form>>({});
  if (!graph) return <output>This response contains an invalid view.</output>;
  const values = graph.byId;
  function render(id: string): React.ReactNode {
    const node = values.get(id);
    if (!node) return null;
    const children = node.children.map((child) => <div key={child}>{render(child)}</div>);
    switch (node.type) {
      case "Stack":
        return (
          <div className={`chat-ui-stack ${node.props.direction} ${node.props.gap}`}>
            {children}
          </div>
        );
      case "Grid":
        return (
          <div
            className="chat-ui-grid"
            style={{
              gridTemplateColumns: "repeat(auto-fit,minmax(min(100%, 11rem),1fr))",
              maxWidth: node.props.columns * 320,
            }}
          >
            {children}
          </div>
        );
      case "Card":
        return (
          <Card>
            {node.props.title && <h3>{node.props.title}</h3>}
            {children}
          </Card>
        );
      case "Heading":
        return <h3>{node.props.text}</h3>;
      case "Text":
        return <p className={node.props.tone}>{node.props.text}</p>;
      case "Badge":
        return <span className={`chat-ui-badge ${node.props.tone}`}>{node.props.text}</span>;
      case "Metric":
        return (
          <dl>
            <dt>{node.props.label}</dt>
            <dd>
              <strong>{node.props.value}</strong> {node.props.detail}
            </dd>
          </dl>
        );
      case "Divider":
        return <hr />;
      case "Link":
      case "Image":
        return <ExternalMedia node={node} scope={scope} />;
      case "Chart":
        return <Chart value={node.props} />;
      case "Bot":
      case "BotTasks":
      case "Routine":
      case "TodoBoard":
        return <SavedReference node={node} scope={scope} />;
      case "TextInput":
      case "SelectInput": {
        const p = node.props;
        const value = fields[p.name]?.value ?? p.initial ?? "";
        const set = (value: string) =>
          setFields((state) => ({ ...state, [p.name]: { label: p.label, value } }));
        return (
          <Label>
            {p.label}
            {node.type === "TextInput" ? (
              <Input
                maxLength={1000}
                placeholder={node.props.placeholder}
                value={value}
                onChange={(e) => set(e.target.value)}
              />
            ) : (
              <Select value={value} onChange={(e) => set(e.target.value)}>
                <option value="" />
                {ordered(node.props.options).map(({ key, value: o }) => (
                  <option key={key} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            )}
          </Label>
        );
      }
      case "Tabs":
        return <Tabs labels={node.props.labels}>{children}</Tabs>;
      case "Details":
        return (
          <details open={node.props.open}>
            <summary>{node.props.summary}</summary>
            {children}
          </details>
        );
      case "Callout":
        return (
          <aside className={node.props.tone}>
            {node.props.title && <strong>{node.props.title}</strong>}
            <p>{node.props.text}</p>
          </aside>
        );
      case "Code":
        return (
          <pre>
            <code>{node.props.code}</code>
          </pre>
        );
      case "Table": {
        const { caption, columns, rows } = node.props;
        return (
          <table>
            {caption && <caption>{caption}</caption>}
            <thead>
              <tr>
                {ordered(columns).map(({ key, value: c }) => (
                  <th key={key}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ordered(rows).map(({ key, value: row }) => (
                <tr key={key}>
                  {ordered(columns).map(({ key, value: c }) => (
                    <td key={key} style={{ textAlign: c.align }}>
                      {row[c.key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      }
      case "KeyValue":
        return (
          <dl>
            {ordered(node.props.items).map(({ key, value: i }) => (
              <div key={key}>
                <dt>{i.label}</dt>
                <dd>{i.value}</dd>
              </div>
            ))}
          </dl>
        );
      case "List": {
        const Tag = node.props.ordered ? "ol" : "ul";
        return (
          <Tag>
            {ordered(node.props.items).map(({ key, value: i }) => (
              <li key={key}>
                {i.title} {i.detail}
              </li>
            ))}
          </Tag>
        );
      }
      case "Progress":
        return (
          <label>
            {node.props.label}
            <progress max={100} value={node.props.value} />
            {node.props.value}% {node.props.detail}
          </label>
        );
      case "Steps":
        return (
          <ol>
            {ordered(node.props.items).map(({ key, value: i }) => (
              <li key={key}>
                <strong>{i.title}</strong> · {i.status} {i.detail}
              </li>
            ))}
          </ol>
        );
      case "Timeline":
        return (
          <ol>
            {ordered(node.props.items).map(({ key, value: i }) => (
              <li key={key}>
                <time>{i.time}</time> {i.title} {i.detail}
              </li>
            ))}
          </ol>
        );
      case "Compare":
        return (
          <div className="chat-ui-grid">
            {ordered(node.props.columns).map(({ key, value: c }) => (
              <section key={key}>
                <h4>{c.title}</h4>
                {c.badge}
                <ul>
                  {ordered(c.points).map(({ key, value }) => (
                    <li key={key}>{value}</li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        );
      case "Choices":
        return (
          <div>
            {ordered(node.props.options).map(({ key, value }) => (
              <Button key={key} disabled={!onDraft} onClick={() => onDraft?.(value.prompt)}>
                {value.label}
              </Button>
            ))}
          </div>
        );
      case "RequestButton":
        return (
          <Button
            disabled={!onDraft}
            onClick={() => {
              const pairs = Array.from(values.values()).flatMap((n) =>
                n.type === "TextInput" || n.type === "SelectInput"
                  ? [`${n.props.label}: ${fields[n.props.name]?.value ?? n.props.initial ?? ""}`]
                  : [],
              );
              onDraft?.([node.props.prompt, pairs.join("\n")].filter(Boolean).join("\n\n"));
            }}
          >
            {node.props.label}
          </Button>
        );
    }
  }
  return <div className="chat-ui">{render(graph.root)}</div>;
}
