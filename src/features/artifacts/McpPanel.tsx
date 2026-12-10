import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";

type Server = { name: string; status: string; url: string | null };
type Operation =
  | { kind: "list" | "figmaStatus" | "figmaLogin" }
  | { kind: "login" | "status"; name: string; url: string };
export function McpPanel({ figma = false }: { figma?: boolean }) {
  const [runner, setRunner] = useState("codex");
  const [rows, setRows] = useState<Server[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  async function run(operation: Operation) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setRows(await invoke<Server[]>("mcp_connections", { runner, operation }));
      },
      async (e) => {
        setRows(null);
        setError(String(e));
      },
      async () => {
        locked.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <section aria-label={figma ? "Figma MCP" : "MCP connections"}>
      <Label>
        MCP runner{" "}
        <Select
          value={runner}
          disabled={busy}
          onChange={(e) => {
            setRunner(e.target.value);
            setRows(null);
            setError("");
          }}
        >
          <option value="codex">Codex</option>
          <option value="claude">Claude Code</option>
        </Select>
      </Label>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => void run({ kind: figma ? "figmaStatus" : "list" })}
      >
        {figma ? "Check Figma MCP status" : "Refresh MCP connections"}
      </Button>
      {rows && rows.length === 0 && <p>No MCP servers configured.</p>}
      {rows?.map((row) => (
        <div key={row.name}>
          <span>
            {row.name} · {row.status}
          </span>{" "}
          {row.url && <code>{row.url}</code>}
          {!figma && runner === "claude" && row.url && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void run({ kind: "status", name: row.name, url: row.url as string })}
            >
              Check {row.name} status
            </Button>
          )}
          {row.url &&
            row.status !== "disabled" &&
            row.status !== "authenticated" &&
            row.status !== "connected" && (
              <Button
                disabled={busy}
                onClick={() =>
                  void run(
                    figma
                      ? { kind: "figmaLogin" }
                      : { kind: "login", name: row.name, url: row.url as string },
                  )
                }
              >
                {figma ? "Connect Figma MCP" : `Sign in to ${row.name}`}
              </Button>
            )}
        </div>
      ))}
      {busy && <output>Waiting for the runner…</output>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
