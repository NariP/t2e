import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { type Artifact, type ArtifactContext, calendarWindow } from "./author";
import { type ArtifactReply, ArtifactReplyCard, actionReply } from "./chat";

export function ConnectorActions({ item, context }: { item: Artifact; context: ArtifactContext }) {
  const m = item.bundle.manifest;
  const [selected, choose] = useState(m.actions?.[0]?.id ?? "");
  const [projectId, setProjectId] = useState("");
  const [calendar, setCalendar] = useState("primary");
  const [target, setTarget] = useState("");
  const [event, setEvent] = useState("");
  const [etag, setEtag] = useState("");
  const [summary, setSummary] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [json, setJson] = useState("");
  const [reply, setReply] = useState<ArtifactReply>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [generation, next] = useState(0);
  const action = m.actions?.find((a) => a.id === selected);
  if (!action) return null;
  const google = m.provider === "googleCalendar";
  const source =
    m.provider === "telegram" ||
    m.provider === "slack" ||
    m.provider === "notion" ||
    m.provider === "figma";
  function args() {
    if (m.provider === "mixpanel")
      return {
        projectId: Number(projectId),
        ...(selected === "events"
          ? {}
          : { fromDate: start, toDate: end, ...(event ? { event } : {}) }),
      };
    if (source && selected === "collect") return { target };
    if (!google) return json.trim() ? JSON.parse(json) : undefined;
    if (selected === "today" || selected === "list")
      return { ...calendarWindow(), calendarId: calendar };
    return {
      calendarId: calendar,
      eventId: event,
      etag,
      ...(summary ? { summary } : {}),
      ...(start ? { start } : {}),
      ...(end ? { end } : {}),
    };
  }
  async function run() {
    if (busy) return;
    setBusy(true);
    setError("");
    setReply(undefined);
    await attempt(
      async () => {
        setReply(await actionReply(item, selected, args(), context, { mode: "risky" }));
        next((g) => g + 1);
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  const fields = selected === "update" || selected === "create";
  return (
    <section aria-label="Connector actions">
      <Label>
        Action{" "}
        <Select
          value={selected}
          onChange={(e) => {
            choose(e.target.value);
            setReply(undefined);
            setError("");
          }}
        >
          {m.actions?.map((a) => (
            <option value={a.id} key={a.id}>
              {a.title} · {a.operation}
            </option>
          ))}
        </Select>
      </Label>
      {m.provider === "mixpanel" && (
        <>
          <Label>
            Mixpanel project ID{" "}
            <Input
              type="number"
              min="1"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            />
          </Label>
          {selected !== "events" && (
            <>
              <Label>
                Mixpanel start date{" "}
                <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
              </Label>
              <Label>
                Mixpanel end date{" "}
                <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
              </Label>
              <Label>
                Mixpanel event <Input value={event} onChange={(e) => setEvent(e.target.value)} />
              </Label>
            </>
          )}
        </>
      )}
      {google && selected !== "today" && (
        <Label>
          Calendar ID <Input value={calendar} onChange={(e) => setCalendar(e.target.value)} />
        </Label>
      )}
      {google && ["get", "update", "delete"].includes(selected) && (
        <Label>
          Event ID <Input value={event} onChange={(e) => setEvent(e.target.value)} />
        </Label>
      )}
      {google && ["update", "delete"].includes(selected) && (
        <Label>
          Current ETag <Input value={etag} onChange={(e) => setEtag(e.target.value)} />
        </Label>
      )}
      {google && fields && (
        <>
          <Label>
            Event title <Input value={summary} onChange={(e) => setSummary(e.target.value)} />
          </Label>
          <Label>
            Start date or timestamp{" "}
            <Input value={start} onChange={(e) => setStart(e.target.value)} />
          </Label>
          <Label>
            End date or timestamp <Input value={end} onChange={(e) => setEnd(e.target.value)} />
          </Label>
        </>
      )}
      {source && selected === "collect" && (
        <Label>
          Source ID{" "}
          <Input
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={
              m.provider === "telegram"
                ? "Approved chat (e.g. channel:7), direct, or blank"
                : m.provider === "slack"
                  ? "Channel ID or blank for personal notifications"
                  : m.provider === "notion"
                    ? "Page or block ID"
                    : "File key"
            }
          />
        </Label>
      )}
      {!google && action.operation !== "read" && (
        <Label>
          Request body (JSON) <Textarea value={json} onChange={(e) => setJson(e.target.value)} />
        </Label>
      )}
      <Button variant="outline" disabled={busy} onClick={() => void run()}>
        Run action
      </Button>
      {reply && <ArtifactReplyCard key={generation} reply={reply} />}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
