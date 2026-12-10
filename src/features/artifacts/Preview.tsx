import { renderToStaticMarkup } from "react-dom/server";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import type { Bundle, Document } from "./author";

function keyed<T>(values: T[]) {
  const occurrences = new Map<string, number>();
  return values.map((value) => {
    const serialized = JSON.stringify(value);
    const count = occurrences.get(serialized) ?? 0;
    occurrences.set(serialized, count + 1);
    return { value, key: JSON.stringify([serialized, count]) };
  });
}

function Contents({ document: doc }: { document: Exclude<Document, { type: "simulator" }> }) {
  if (doc.type === "journalEvent") return <p>{doc.topic} → Journal</p>;
  if (doc.type === "inboxLookup")
    return (
      <p>
        {doc.prefix} → {doc.field}
      </p>
    );
  if (doc.type === "table")
    return (
      <table>
        <thead>
          <tr>
            {keyed(doc.columns).map(({ value: column, key }) => (
              <th key={key}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {keyed(doc.rows).map(({ value: row, key }) => (
            <tr key={key}>
              {keyed(row).map(({ value: cell, key }) => (
                <td key={key}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <ul>
      {keyed(doc.type === "list" ? doc.items : doc.steps).map(({ value: s, key }) => (
        <li key={key}>{s}</li>
      ))}
    </ul>
  );
}
export function AddonFrame({ title, document }: { title: string; document: Document }) {
  if (document.type === "simulator")
    return (
      <iframe
        title={title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        src={`./addon-simulator.html#${encodeURIComponent(JSON.stringify(document))}`}
      />
    );
  const html = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta
          httpEquiv="Content-Security-Policy"
          content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"
        />
        <style>
          {
            "body{font:15px system-ui;color:#243c38;margin:12px}td,th{padding:.25em .65em;text-align:left}ul{padding-inline-start:1.5em}"
          }
        </style>
      </head>
      <body>
        <Contents document={document} />
      </body>
    </html>,
  );
  return <iframe title={title} sandbox="" srcDoc={html} />;
}
export function ArtifactPreview({ bundle }: { bundle: Bundle }) {
  const m = bundle.manifest;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{m.name}</CardTitle>
        <small>
          {m.kind} · v{m.version}
        </small>
      </CardHeader>
      <CardContent>
        {m.baseUrl && <p>{m.baseUrl}</p>}
        {m.actions?.map((a) => (
          <p key={a.id}>
            <strong>{a.title}</strong> · {a.operation} <code>{a.path}</code>
          </p>
        ))}
        {m.steps && (
          <ol>
            {keyed(m.steps).map(({ value: s, key }) => (
              <li key={key}>{s}</li>
            ))}
          </ol>
        )}
        {m.panels?.map((p) => (
          <div key={p.id}>
            <h3>{p.title}</h3>
            <AddonFrame title={p.title} document={bundle.files[p.entry]} />
          </div>
        ))}
        {m.scripts?.map((s) => (
          <p key={s}>{s}</p>
        ))}
        {m.headers?.map((h) => (
          <p key={h.id}>Header · {h.title}</p>
        ))}
      </CardContent>
    </Card>
  );
}
