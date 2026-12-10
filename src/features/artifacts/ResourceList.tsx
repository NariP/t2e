import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { attempt } from "../../lib/attempt";
import { chooseConnectorKey, selectConnectorKey } from "../organizations/connector-keys";
import { useDirectory } from "../organizations/store";
import type { Artifact, ArtifactContext } from "./author";
export function ResourceList({ item, context }: { item: Artifact; context: ArtifactContext }) {
  const { directory } = useDirectory();
  const [scope, change] = useState("");
  const [rows, setRows] = useState<{ id: string; name: string; status: string }[] | null>(null);
  const [choices, choose] = useState<string[]>([]);
  const [message, notice] = useState("");
  const [busy, lock] = useState(false);
  const service = item.bundle.manifest.actions?.[0]?.id;
  const origin = item.bundle.manifest.baseUrl;
  async function run(key?: string) {
    if (busy || !origin || !service) return;
    lock(true);
    notice("");
    setRows(null);
    await attempt(
      async () => {
        if (key) await chooseConnectorKey(item.id, context.organization, origin, key);
        const choice = await selectConnectorKey(item.id, context.organization, origin, true);
        if (choice.kind === "choose") {
          choose(choice.ids);
          return;
        }
        if (choice.kind !== "ready")
          throw Error("Bind an available account to this connector first.");
        choose([]);
        const data = await invoke<{ rows: { id: string; name: string; status: string }[] }>(
          "run_artifact_action",
          {
            call: {
              id: item.id,
              revision: item.revision,
              action: service,
              requestId: crypto.randomUUID(),
              context,
              mode: "risky",
              confirmed: false,
              account: choice.id,
              body: { scope },
            },
          },
        );
        setRows(data.rows);
      },
      (e) => notice(String(e)),
      () => lock(false),
    );
  }
  const help: Record<string, string> = {
    gcp: "Bind the email of your signed-in gcloud account.",
    vercel: "Bind the username of your signed-in Vercel CLI account.",
    oracle: "Bind your local OCI profile name and enter the tenancy or compartment OCID.",
    github: "Bind a GitHub token with read access to repositories.",
    sentry: "Bind a Sentry token with project read access and enter the organization slug.",
    clarity: "Bind the project’s Clarity data-export token.",
  };
  return (
    <section aria-label="Service resources">
      {service && <p>{help[service]}</p>}
      {["github", "gcp", "vercel", "oracle", "sentry"].includes(service ?? "") && (
        <Label>
          Resource scope{" "}
          <Input
            value={scope}
            onChange={(e) => {
              change(e.target.value);
              setRows(null);
            }}
          />
        </Label>
      )}
      <Button disabled={busy} onClick={() => void run()}>
        List resources
      </Button>
      {choices.map((id) => (
        <Button key={id} disabled={busy} onClick={() => void run(id)}>
          {directory?.accounts.find((a) => a.id === id)?.label ?? id}
        </Button>
      ))}
      {message && <p role="alert">{message}</p>}
      {rows &&
        (rows.length === 0 ? (
          <p>No resources found.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Identifier</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td>{r.id}</td>
                  <td>{r.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
    </section>
  );
}
