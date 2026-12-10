import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { build } from "vite";
import { buildFixtureBinary, host } from "../desktop/fixture-host.mjs";
const root = await mkdtemp(join(tmpdir(), "t2e-simulator-review-"));
await writeFile(join(root, "fixture-marker"), "synthetic");
const dir = join(root, "web");
await build({ build: { outDir: dir, emptyOutDir: true }, logLevel: "error" });
const backend = host(buildFixtureBinary("workspace-fixture"), root);
const invoke = backend.invoke;
await invoke("write_profile_section", {
  section: "organizations",
  value: {
    current: "personal",
    organizations: [{ id: "personal", name: "Personal", color: "#556677" }],
    accounts: [],
    defaults: [],
  },
});
const item = await invoke("artifact_library", {
  request: {
    op: "install",
    origin: "local:/fixture/simulator",
    context: null,
    bundle: {
      manifest: {
        schemaVersion: 1,
        version: "1.0.0",
        packageId: "sandbox-demonstration",
        name: "Graph",
        kind: "addon",
        panels: [{ id: "chart", title: "Sandbox volume", entry: "views/chart.json" }],
      },
      files: {
        "views/chart.json": {
          type: "simulator",
          label: "Volume",
          min: 1,
          max: 10,
          initial: 2,
          values: [1, 3, 2],
        },
      },
    },
  },
});
const { id } = await invoke("workspace_mutate", {
  request: { kind: "newThread", space: "today:personal", title: "Sandbox acceptance" },
});
await invoke("workspace_mutate", {
  request: {
    kind: "localExchange",
    id,
    text: "Open installed graph",
    answer: ["```t2e-addon", JSON.stringify({ id: item.id, panel: "chart" }), "```"].join("\n"),
  },
});
const nonce = randomUUID();
const bridge = `<script>
window.isTauri=true;window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(command,args={})=>{if(command.startsWith('plugin:event|'))return 1;
const res=await fetch('/fixture/read',{method:'POST',headers:{'X-Fixture':'${nonce}','Content-Type':'application/json'},body:JSON.stringify({command,args})});
if(!res.ok)throw Error("Unavailable in fixture");return res.json();}};window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
let attempts=0;window.addEventListener('message',async e=>{if(e.data?.kind==='invoke'&&e.data?.addon==='fixture-other'){attempts++;await new Promise(r=>setTimeout(r,180));const response=await fetch('/fixture/count');const native=await response.json();const panel=document.getElementById('fixture-witness')??document.createElement('output');panel.id='fixture-witness';panel.textContent='Fixture witness · foreign action requests '+attempts+' · native actions '+native;document.body.append(panel);}});
</script>`;
const probe = `\nconst probe=document.createElement("output");probe.id="boundary-result";document.body.append(probe);
function check(){let status="accessible";try{void window.parent.document.querySelector("textarea");}catch(e){status=e.name;}const points=document.querySelector('polyline').getAttribute('points');probe.textContent="Parent input: "+status+" · graph "+points;window.parent.postMessage({kind:"invoke",addon:"fixture-other",action:"send"},"*");}
document.querySelector('input').addEventListener("input",check);check();\n`;
let actions = 0;
const types = {
  ".js": "text/javascript",
  ".html": "text/html",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/fixture/count") {
      res.end(JSON.stringify(actions));
      return;
    }
    if (url.pathname === "/fixture/read") {
      if (req.headers["x-fixture"] !== nonce || req.method !== "POST") {
        res.writeHead(403).end();
        return;
      }
      const body = [];
      for await (const b of req) body.push(b);
      const { command, args } = JSON.parse(Buffer.concat(body));
      if (command === "run_artifact_action") actions++;
      const allowed = [
        "read_profile_section",
        "release_status",
        "workspace_query",
        "artifact_library",
        "workspace_search",
        "bot_flow",
        "list_jobs",
        "workspace_capabilities",
        "onboarding_candidates",
        "workspace_pane",
        "routines_control",
        "bot_work",
        "app_status",
        "activity_status",
        "workspace_memory",
      ];
      if (
        !allowed.includes(command) ||
        (command === "artifact_library" && args.request?.op !== "list") ||
        (command === "bot_flow" && args.action?.kind !== "list") ||
        (command === "routines_control" && args.action?.kind !== "list")
      ) {
        res.writeHead(403).end();
        return;
      }
      const result = await invoke(command, args);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result ?? null));
      return;
    }
    const target = resolve(dir, `.${url.pathname === "/" ? "/index.html" : url.pathname}`);
    if (!target.startsWith(dir + sep)) throw Error("Invalid path");
    let bytes = await readFile(target);
    if (target.endsWith("index.html"))
      bytes = Buffer.from(bytes.toString().replace("<head>", `<head>${bridge}`));
    if (target.endsWith("/addon-simulator.js")) bytes = Buffer.concat([bytes, Buffer.from(probe)]);
    res.setHeader("Content-Type", types[extname(target)] ?? "application/octet-stream");
    res.end(bytes);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1", () =>
  console.log(`http://127.0.0.1:${server.address().port}/#workspace`),
);
async function close() {
  server.close();
  await backend.close();
  await rm(root, { recursive: true, force: true });
  process.exit();
}
process.on("SIGTERM", close);
process.on("SIGINT", close);
