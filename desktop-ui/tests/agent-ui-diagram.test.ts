import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { uiCatalog, uiInstructions } from "../../integrations/agent-bridge/agent-ui.ts";
import { buildUi as build } from "../../tests/support/ui.mjs";

async function loadParseAgentUi() {
  const result = await build({
    entryPoints: [resolve(import.meta.dirname, "../src/lib/agent-ui-catalog.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"test"' },
  });
  const encoded = Buffer.from(result.outputFiles[0].text).toString("base64");
  const mod = await import(`data:text/javascript;base64,${encoded}`);
  return mod.parseAgentUi as (source: string) => {
    root: string;
    elements: Record<string, { type: string; props?: { title?: string; source?: string } }>;
  };
}

const parseAgentUi = await loadParseAgentUi();

test("parseAgentUi accepts Diagram inside Card and normalizes line breaks", () => {
  const spec = parseAgentUi(
    JSON.stringify({
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "System" }, children: ["flow"] },
        flow: {
          type: "Diagram",
          props: {
            title: "Architecture",
            source: 'flowchart LR\n A["UI<br>Layer"] --> B["Host"]',
          },
        },
      },
    }),
  );
  assert.equal(spec.root, "card");
  assert.equal(spec.elements.flow?.props?.title, "Architecture");
  assert.equal(spec.elements.flow?.props?.source, 'flowchart LR\n A["UI<br/>Layer"] --> B["Host"]');
});

test("parseAgentUi rejects unsafe or malformed Diagram sources", () => {
  const wrap = (source: string) =>
    JSON.stringify({
      root: "d",
      elements: { d: { type: "Diagram", props: { source } } },
    });
  for (const invalid of [
    'flowchart LR\n click A "https://example.com"',
    "flowchart LR\n A[https://example.com]",
    'graph LR\n a["x<br/><img src=x>"]',
    "piechart\n A: 1",
    `flowchart LR\n${" A --> B\n".repeat(251)}`,
  ]) {
    assert.throws(() => parseAgentUi(wrap(invalid)), invalid.slice(0, 32));
  }
});

test("agent-bridge uiCatalog and instructions expose Diagram", () => {
  const result = uiCatalog({ components: ["Diagram"] });
  const schema = result.components.Diagram as {
    props?: { required?: string[]; properties?: Record<string, unknown> };
  };
  assert.ok(schema?.props?.properties?.source);
  assert.ok(schema?.props?.properties?.title);
  assert.deepEqual(schema?.props?.required, ["source"]);
  assert.match(uiInstructions, /Diagram\{source,title\?\}/);
});
