import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import type { Artifact, ArtifactContext, ToolStep } from "./author";
import { type ArtifactReply, ArtifactReplyCard } from "./chat";
import { library } from "./client";
import { reviewScript } from "./script";
export function ScriptRunner({
  item,
  context,
  items,
  onSave,
  entry,
}: {
  item: Artifact;
  context: ArtifactContext;
  items: Artifact[];
  onSave: (saved: Artifact) => void;
  entry?: string;
}) {
  const doc = entry ? item.bundle.files[entry] : undefined;
  const def = entry && doc?.type === "steps" ? doc : item.bundle.manifest;
  const steps = def.steps ?? [];
  const existing = def.calls ?? [];
  const connectors = items.filter((i) => i.bundle.manifest.kind === "connector");
  const [draft, setDraft] = useState<ToolStep[] | null>(null);
  const [inputs, setInputs] = useState("{}");
  const [reply, setReply] = useState<ArtifactReply>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function perform(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    await attempt(
      async () => {
        await fn();
      },
      async (e) => {
        setMessage(String(e));
      },
      async () => {
        setBusy(false);
        lock.current = false;
      },
    );
  }
  function change(index: number, patch: Partial<ToolStep>) {
    setDraft(
      (current) => current?.map((step, i) => (i === index ? { ...step, ...patch } : step)) ?? null,
    );
  }
  async function save() {
    if (!draft) return;
    const copy = structuredClone(item.bundle);
    if (entry) {
      const doc = copy.files[entry];
      if (doc?.type !== "steps") throw Error("Missing script entry");
      doc.calls = draft;
    } else copy.manifest.calls = draft;
    const updated = await library.edit(item, copy, context);
    onSave(updated);
    setReply(undefined);
    setDraft(null);
    setMessage("Saved tool sequence.");
  }
  return (
    <section aria-label="Script tools">
      {!item.origin && !draft && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setReply(undefined);
            setDraft(
              steps.map((_, i) => existing[i] ?? { connector: "", revision: 0, action: "" }),
            );
          }}
        >
          Edit tool sequence
        </Button>
      )}
      {draft && (
        <>
          {steps.map((label, i) => {
            const n = i + 1;
            const step = draft[i];
            const connector = connectors.find((c) => c.id === step.connector);
            return (
              <fieldset key={`${n}-${label}`}>
                <legend>
                  {n}. {label}
                </legend>
                <Label>
                  {`Connector for step ${n} `}
                  <Select
                    value={step.connector}
                    onChange={(e) => {
                      const selected = connectors.find((c) => c.id === e.target.value);
                      change(i, {
                        connector: selected?.id ?? "",
                        revision: selected?.revision ?? 0,
                        action: "",
                      });
                    }}
                  >
                    <option value="">Choose a connector</option>
                    {connectors.map((c) => (
                      <option value={c.id} key={c.id}>
                        {c.bundle.manifest.name} · {c.origin ?? "Studio"}
                      </option>
                    ))}
                  </Select>
                </Label>
                <Label>
                  {`Action for step ${n} `}
                  <Select
                    value={step.action}
                    onChange={(e) => change(i, { action: e.target.value })}
                  >
                    <option value="">Choose an action</option>
                    {connector?.bundle.manifest.actions?.map((a) => (
                      <option value={a.id} key={a.id}>
                        {a.title} · {a.operation}
                      </option>
                    ))}
                  </Select>
                </Label>
                <Label>
                  {`Input name for step ${n} `}
                  <Input
                    value={step.input ?? ""}
                    onChange={(e) => change(i, { input: e.target.value.trim() || undefined })}
                  />
                </Label>
              </fieldset>
            );
          })}
          <Button
            disabled={busy || draft.some((step) => !step.connector || !step.action)}
            onClick={() => void perform(save)}
          >
            Save tool sequence
          </Button>
          <Button variant="ghost" onClick={() => setDraft(null)}>
            Cancel edits
          </Button>
        </>
      )}
      {!draft && existing.length > 0 && (
        <>
          <Label>
            Script inputs{" "}
            <Textarea
              value={inputs}
              onChange={(e) => {
                setInputs(e.target.value);
                setReply(undefined);
              }}
            />
          </Label>
          <Button
            disabled={busy}
            onClick={() =>
              void perform(async () =>
                setReply(await reviewScript(item, context, JSON.parse(inputs), entry)),
              )
            }
          >
            Review script run
          </Button>
        </>
      )}
      {reply && <ArtifactReplyCard key={reply.text} reply={reply} />}
      {message && <output>{message}</output>}
    </section>
  );
}
